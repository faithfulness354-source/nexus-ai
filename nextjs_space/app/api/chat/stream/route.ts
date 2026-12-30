export const dynamic = "force-dynamic";
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { createLLMStream } from '@/lib/llm/router';
import { resolveChatContext, resolveChatTarget } from '@/lib/llm/resolve';
import { estimateTokens } from '@/lib/tokens';
import { CONTEXT_WINDOWS, DEFAULT_MODEL } from '@/lib/types';
import { getViewer, can, consumeCredit, refundCredit, canAccessSession, unauthorized, forbidden, nsfwLocked } from '@/lib/access';
import {
  acquireGenerationSlot,
  bumpTextSwipeCount,
  getTextSwipeCount,
  GenerationLimitError,
} from '@/lib/generation-limits';
import { canTextSwipe, MAX_TEXT_SWIPES, textSwipeCreditCost } from '@/lib/reroll-costs';
import { canViewCharacter } from '@/lib/card-visibility';
import { adultCardsEnabled } from '@/lib/nsfw-account';
import { characterImpliesNsfw } from '@/lib/nsfw-notice';
import {
  assertNsfwAccess,
  logModerationFlag,
  moderateGenerationText,
  moderationBlockedResponse,
} from '@/lib/trust-safety';
import { TIERS, isProModel, clampSampling, SAMPLING_LIMITS } from '@/lib/tiers';
import { acquireSlot, laneFor, QueueTimeoutError } from '@/lib/priority-queue';
import { stripSceneTags } from '@/lib/scene-tags';
import { applyScripts, trimIncompleteTail, fillMacros, formatPersona, personaAnchor, pickPersona, selectLore, formatLoreContext, LORE_TOKEN_BUDGET, type LorePlacement } from '@/lib/hubs';
import { personaDto } from '@/lib/persona-server';
import { unpackList } from '@/lib/hub-server';
import { compilePerceivedAppearance } from '@/lib/persona-appearance';
import { loadImage } from '@/lib/avatar-snapshot';
import { messageContent, sanitizeChatHistory, spliceDeletedMessages, usableImages, type ProviderImage } from '@/lib/llm/messages';
import {
  extractMessageImageUrl,
  needsLiveVlmLook,
  personaAppearanceInjection,
  recentTurnsMentionAttireOrNpc,
  VISUAL_PERCEPTION_RULE,
} from '@/lib/vision/chat-perception';
import { resolveVlmChatTarget } from '@/lib/vision/vlm';
import { listActiveMessages, nextMessageIndex } from '@/lib/llm/active-messages';
import { characterGreeting } from '@/lib/greeting';
import { stripPromptLeak } from '@/lib/prompt-leak';
import { logEvent } from '@/lib/logger';
import { syncMessageToCloud } from '@/lib/supabase/sync';
import { loadConversationSummary } from '@/lib/supabase/conversation-summary';
import { refreshConversationSummary } from '@/lib/chat/rolling-summary';
import {
  LIVE_WINDOW_MESSAGES, CONDITIONAL_WINDOW, guardWindowText, hasPersonaTrigger,
  windowForModel, reportTokenSavings,
} from '@/lib/chat/token-optimizer';
import { cacheableSystemBlocks, openRouterSessionId } from '@/lib/llm/openrouter-cache';
import {
  payloadPolicy, minify, fullCharacterPrompt, trackedMeters, progressionStatus, parseMeterValues, assembleTierPayload,
  OUTPUT_FLOOR_TOKENS, OUTPUT_CEILING_TOKENS, buildCacheableSystemPrompt, HISTORY_MESSAGE_LIMIT,
} from '@/lib/payload-router';
import { commitWorldTurn, loadWorldPrompt } from '@/lib/world/engine';

function wordList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((word): word is string => typeof word === 'string');
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((word): word is string => typeof word === 'string');
    } catch { /* stored text is not a list */ }
  }
  return [];
}

export async function POST(request: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return unauthorized();
  let charged = false;
  let chargedAmount = 0;
  let sessionId = '';
  let textSlot: Awaited<ReturnType<typeof acquireGenerationSlot>> | null = null;
  let swipeTurnId: string | null = null;
  try {
    const body = await request.json();
    const {
      sessionId: incomingSessionId,
      content: rawContent,
      model: overrideModel,
      personaId: requestedPersonaId,
      imageUrl: bodyImageUrl,
      image: bodyImage,
      regenerate: regenerateFlag,
      replaceAssistantId: replaceAssistantRaw,
    } = body ?? {};
    sessionId = String(incomingSessionId ?? '');
    const isRegenerate = regenerateFlag === true;
    const replaceAssistantId = typeof replaceAssistantRaw === 'string' ? replaceAssistantRaw.trim() : '';

    if (!sessionId || (!rawContent && !isRegenerate)) {
      return new Response(JSON.stringify({ error: 'sessionId and content required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (isRegenerate && !replaceAssistantId) {
      return new Response(JSON.stringify({ error: 'replaceAssistantId required for regenerate', code: 'REGENERATE_TARGET_REQUIRED' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Load session with character and settings
    const session = await prisma.chatSession.findUnique({
      where: { id: sessionId },
      include: {
        character: true,
        generationSettings: true,
      },
    });

    if (!session) {
      return new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (!canAccessSession(viewer, session)) return forbidden('This chat belongs to another account.');
    if (session.character && !canViewCharacter({ isCreatorAdmin: viewer.isCreatorAdmin, userId: viewer.user.id }, session.character)) {
      return new Response(JSON.stringify({ error: 'This character is not available.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    const characterIsNsfw = !!(session.character && (session.character.nsfw || characterImpliesNsfw(session.character)));
    if (characterIsNsfw) {
      const nsfwGate = await assertNsfwAccess(viewer);
      if (nsfwGate) return nsfwGate;
      if (!(await adultCardsEnabled(viewer))) return nsfwLocked();
    }

    // Hard blocklist before credits / LLM — prohibited content never deducts credits.
    const moderation = moderateGenerationText(
      typeof rawContent === 'string' ? rawContent : '',
      session.character?.name,
      session.character?.personality,
      session.character?.summary,
      session.character?.scenario,
      session.character?.systemPrompt,
    );
    if (!moderation.allowed) {
      await logModerationFlag({
        userId: viewer.user.id,
        route: '/api/chat/stream',
        category: moderation.category || 'illegal',
        matched: moderation.matched,
      });
      return moderationBlockedResponse(moderation);
    }

    try {
      textSlot = await acquireGenerationSlot(viewer.user.id, 'text');
    } catch (err) {
      if (err instanceof GenerationLimitError) {
        return new Response(JSON.stringify({ error: err.message, code: err.code, ...(err.meta ?? {}) }), {
          status: err.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw err;
    }

    let turnUserMessage: { id: string; content: string; index: number } | null = null;
    let swipeCount = 0;
    if (isRegenerate) {
      const assistant = await prisma.message.findFirst({
        where: { id: replaceAssistantId, sessionId, role: 'ASSISTANT', deleted: false },
      });
      if (!assistant) {
        await textSlot.release();
        return new Response(JSON.stringify({ error: 'Assistant message not found', code: 'REGENERATE_TARGET_MISSING' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const priorUser = await prisma.message.findFirst({
        where: { sessionId, role: 'USER', deleted: false, index: { lt: assistant.index } },
        orderBy: { index: 'desc' },
      });
      if (!priorUser) {
        await textSlot.release();
        return new Response(JSON.stringify({ error: 'No user turn found to regenerate', code: 'REGENERATE_TURN_MISSING' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      turnUserMessage = { id: priorUser.id, content: priorUser.content, index: priorUser.index };
      swipeCount = await getTextSwipeCount(priorUser.id);
      if (!canTextSwipe(swipeCount)) {
        await textSlot.release();
        return new Response(JSON.stringify({
          error: `This turn has reached the maximum of ${MAX_TEXT_SWIPES} regenerations.`,
          code: 'TEXT_SWIPE_LIMIT',
          swipeCount,
          maxSwipes: MAX_TEXT_SWIPES,
        }), { status: 429, headers: { 'Content-Type': 'application/json' } });
      }
      // Soft-delete the assistant reply being replaced (never free unlimited swipes).
      await prisma.message.update({ where: { id: assistant.id }, data: { deleted: true } });
      swipeTurnId = priorUser.id;
    }

    const creditCost = isRegenerate ? textSwipeCreditCost(swipeCount) : 1;
    // Daily credits: every send/swipe deducts; regenerations escalate after 3 swipes.
    if (!(await consumeCredit(viewer, creditCost))) {
      await textSlot.release();
      const limit = TIERS[viewer.tier].dailyCredits;
      return new Response(JSON.stringify({
        error: limit == null
          ? `You've reached today's message fair-use limit.`
          : `You've used all ${limit} daily credits on the ${TIERS[viewer.tier].name} plan.`,
        code: 'OUT_OF_CREDITS',
        tier: viewer.tier,
        cost: creditCost,
      }), { status: 429, headers: { 'Content-Type': 'application/json' } });
    }
    charged = true;
    chargedAmount = creditCost;

    const character = session.character;

    // Viewer's management hubs: personas, lorebooks and custom scripts.
    const userId = viewer.user.id;
    // Plan-capped payload routing (4k/16k/32k/64k), fixed 250–350 token output band for every tier.
    const policy = payloadPolicy(viewer.tier, viewer.isAdmin, CONTEXT_WINDOWS?.[overrideModel ?? session.model] ?? null);
    const [personas, lorebooks, scripts, lastMeter] = await Promise.all([
      prisma.persona.findMany({ where: { userId } }),
      policy.lore && can(viewer, 'customPrompts')
        ? prisma.lorebook.findMany({ where: { userId, enabled: true }, include: { entries: true } })
        : Promise.resolve([]),
      prisma.userScript.findMany({ where: { userId, enabled: true } }),
      prisma.meterState.findFirst({ where: { sessionId }, orderBy: { messageIndex: 'desc' } }),
    ]);
    const personaChoice = typeof requestedPersonaId === 'string' && requestedPersonaId.trim()
      ? requestedPersonaId.trim()
      : session.personaId;
    const persona = pickPersona(personas.map(personaDto), session.characterId, personaChoice);
    const userName = persona?.name?.trim() || 'User';
    const charName = character?.name || 'Character';
    // Pre-response scripts rewrite the user's message before it is saved and sent.
    const sourceText = isRegenerate ? (turnUserMessage?.content ?? String(rawContent ?? '')) : String(rawContent);
    const content = applyScripts(sourceText, scripts, 'PRE').trim() || sourceText;
    // Advanced sampling (temperature/top-p/penalties) is a Premium+ feature; others use defaults.
    const genSettings = can(viewer, 'advancedGeneration')
      ? session.generationSettings && {
          ...session.generationSettings,
          temperature: clampSampling('temperature', session.generationSettings.temperature) ?? SAMPLING_LIMITS.temperature.default,
          topP: clampSampling('topP', session.generationSettings.topP) ?? SAMPLING_LIMITS.topP.default,
        }
      : session.generationSettings
        ? { ...session.generationSettings, temperature: 0.8, topP: 0.95, frequencyPenalty: 0, presencePenalty: 0 }
        : null;
    const llmSettings = { ...(genSettings ?? {}), maxTokens: policy.maxOutputTokens };
    const requestedModel = overrideModel ?? session.model;
    const modelDowngraded = isProModel(requestedModel) && !can(viewer, 'proModels');
    const allowedModel = modelDowngraded ? DEFAULT_MODEL : requestedModel;

    // Persist the user's line before any model response, including a rejected key or a failed stream.
    // Regenerations reuse the existing user turn — never insert a duplicate free swipe.
    const storedMessages = await listActiveMessages(sessionId);
    const nextIndex = await nextMessageIndex(sessionId);
    let savedUserMessage: { id: string; content?: string };
    if (isRegenerate && turnUserMessage) {
      savedUserMessage = turnUserMessage;
    } else {
      savedUserMessage = await prisma.message.create({
        data: {
          sessionId,
          role: 'USER',
          content,
          model: allowedModel,
          tokenCount: estimateTokens(content),
          index: nextIndex,
        },
      });
      void syncMessageToCloud(savedUserMessage as any, viewer.user);
    }

    // Resolve provider/model. When NOVELAI_API_KEY is set, the selected model is forwarded to NovelAI.
    const target = await resolveChatTarget(session.provider, allowedModel);
    if (!target) {
      await refundCredit(viewer, chargedAmount);
      charged = false;
      await textSlot.release();
      return new Response(JSON.stringify({ error: 'No active API key. Open Settings → API to add a key or turn the provider back on.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'X-User-Message-Id': savedUserMessage.id },
      });
    }
    let provider = target.provider;
    let useModel = target.model;
    let providerConfig = target.config;

    // Character, persona, lore, and world state share an 800-token cap. Example dialogue is omitted.
    const meters = trackedMeters(character?.customRules);
    const latestMeters = (lastMeter?.metersJson ?? null) as Record<string, number> | null;
    const characterParts: string[] = [
      fullCharacterPrompt({
        name: charName, title: character?.title, personality: character?.personality, systemPrompt: character?.systemPrompt,
        summary: character?.summary, scenario: character?.scenario, customRules: character?.customRules,
      }),
    ];
    const contextParts: string[] = [];
    // Rolling summary: Supabase `conversation_summary` is the source of truth for long sessions
    // (mirrored to ChatSession.memorySummary). Only the last 12 turns are sent verbatim below.
    const conversationSummary = await loadConversationSummary(sessionId, viewer.user);
    const priorSummary = conversationSummary.summary;
    if (priorSummary) contextParts.push(`Story so far (canon): ${minify(priorSummary)}`);
    const priorCount = storedMessages.length;
    const openingTurn = priorCount <= 1;
    const lastMessageAt = storedMessages.at(-1)?.createdAt;
    // A persona switch or edit bumps the session after the last stored message. The next turn reloads identity and keeps history.
    const personaRefresh = !openingTurn && !!lastMessageAt && session.updatedAt > lastMessageAt;

    // Rule A: live image → VLM only on attachment, first encounter, or inspection when cache is stale.
    const attachedImageUrl = extractMessageImageUrl(
      String(rawContent ?? ''),
      typeof bodyImageUrl === 'string' ? bodyImageUrl : (typeof bodyImage === 'string' ? bodyImage : null),
    );
    const liveVlm = needsLiveVlmLook({
      historyLength: priorCount + 1,
      userMessage: String(rawContent ?? ''),
      attachedImageUrl,
      persona: persona ?? null,
    });

    let personaImages: ProviderImage[] = [];
    let useVlmTurn = false;
    if (liveVlm) {
      const imageSource = attachedImageUrl || persona?.avatar || '';
      if (imageSource) {
        try {
          const portrait = await loadImage(imageSource);
          if (portrait) {
            personaImages = usableImages([{ mimeType: portrait.mime, data: portrait.data }]);
          }
        } catch { /* missing portrait stays text-only */ }
      }
      if (personaImages.length) {
        const vlmTarget = await resolveVlmChatTarget();
        if (vlmTarget) {
          provider = vlmTarget.provider;
          useModel = vlmTarget.model;
          providerConfig = vlmTarget.config;
          useVlmTurn = true;
        } else {
          // No OpenRouter key: keep the fast text model and drop the image payload.
          personaImages = [];
        }
      }
    }

    const recentTexts = [
      ...storedMessages.slice(-2).map((m) => messageContent(m.content)),
      String(rawContent ?? ''),
    ];
    const injectFullVisual = recentTurnsMentionAttireOrNpc(recentTexts) || openingTurn || personaRefresh;

    // Conditional context guard: heavy persona/lore only loads when a trigger hits the last 4 turns.
    const guardWindow = guardWindowText(storedMessages, content, CONDITIONAL_WINDOW);
    const personaHeavy = injectFullVisual || hasPersonaTrigger(guardWindow);

    const personaParts: string[] = [];
    if (persona) {
      if (useVlmTurn) {
        // Live image is attached; keep a short text cue so NovelAI fallbacks still know identity.
        personaParts.push(compilePerceivedAppearance(persona, { preferAnchor: true }));
      } else {
        const cached = personaAppearanceInjection(persona, personaHeavy ? 'full' : 'anchor');
        if (cached) personaParts.push(cached);
        else personaParts.push(compilePerceivedAppearance(persona, { preferAnchor: !personaHeavy }));
      }
      const notes = formatPersona(persona);
      personaParts.push([
        `The user plays {{user}} (${personaAnchor(persona)}).`,
        'You can see their appearance and you know their traits and background.',
        useVlmTurn ? 'Their latest message includes a portrait image. That image is what {{user}} looks like right now — react to exact proportions, clothing fit, exposure, and physiological cues you see.' : '',
        'Let those details change what you notice, how you address them, and how you react.',
        'Never speak, decide, or act for them.',
        notes || '',
      ].filter(Boolean).join(' '));
      if (personaRefresh) personaParts.push(`Persona update: {{user}} is now ${personaAnchor(persona)}. Continue this same conversation and do not restart the scene.`);
    }
    personaParts.push(VISUAL_PERCEPTION_RULE);
    const greeting = character ? characterGreeting(character, userName) : '';
    if (openingTurn && greeting) {
      contextParts.push(`Opening line already shown to {{user}}. Do not repeat it:\n${greeting}`);
    }
    const books = lorebooks.filter((b) =>
      b.scope === 'GLOBAL' ||
      (b.scope === 'CHARACTER' && unpackList(b.characterIds).includes(session.characterId)) ||
      (b.scope === 'PERSONA' && !!persona && unpackList(b.personaIds).includes(persona.id)));
    let loreText = '';
    // Heavy lorebook entries are keyword-scanned against the last 4 turns only, not the whole thread.
    // The lore budget is capped by the plan so a large lorebook cannot crowd out active memory.
    if (books.length) {
      const recent = [...windowForModel(storedMessages, CONDITIONAL_WINDOW).map((m) => m.content), content];
      const loreBudget = Math.max(200, Math.min(LORE_TOKEN_BUDGET, Math.floor(policy.inputBudget * 0.25)));
      const lore = selectLore(books.flatMap((b) => b.entries.map((entry) => ({
        title: entry.title,
        keys: unpackList(entry.keys),
        content: entry.content,
        order: entry.order,
        priority: entry.priority,
        depth: entry.depth,
        enabled: entry.enabled,
        constant: entry.constant,
        placement: (entry.placement === 'personality' || entry.placement === 'scenario' || entry.placement === 'example_dialogs' ? entry.placement : 'default') as LorePlacement,
      }))), recent, loreBudget);
      loreText = formatLoreContext(lore);
    }
    if (can(viewer, 'customPrompts')) {
      const prompts = scripts.filter((s) => s.kind === 'PROMPT' && s.promptText.trim()).sort((a, b) => a.order - b.order);
      if (prompts.length) personaParts.push(prompts.map((s) => s.promptText.trim()).join('\n'));
    }
    // Live tracker goes last so it is the freshest instruction the model reads before writing.
    contextParts.push(progressionStatus(meters, latestMeters, storedMessages.length + 1));
    contextParts.push(`Reply length: at least four paragraphs, about ${OUTPUT_FLOOR_TOKENS}-${OUTPUT_CEILING_TOKENS} tokens, then the status line. A one to five line reply is too short. Finish the beat with action, spoken lines, and how {{char}} reacts.`);
    const fill = (parts: string[]) => fillMacros(parts.filter(Boolean).join('\n\n'), charName, userName);
    let worldBlock = '';
    try {
      worldBlock = await loadWorldPrompt(sessionId, content, {
        provider,
        model: useModel,
        apiKey: providerConfig.apiKey,
        baseUrl: providerConfig.baseUrl,
      });
    } catch (worldErr) {
      console.error('[world] context failed:', worldErr);
    }
    const builtPrompt = buildCacheableSystemPrompt({
      world: worldBlock,
      persona: fill(personaParts),
      character: fill(characterParts),
      lore: fill([loreText]),
      context: fill(contextParts),
    });
    const systemPrompt = builtPrompt.prompt;
    const definitionTokens = builtPrompt.definitionTokens;

    // Only the newest messages are prepared for the model. The full thread stays in the database and the UI.
    const liveStored = spliceDeletedMessages(storedMessages);
    const recentStored = liveStored;
    const greetingText = greeting.trim();
    const historyForModel = sanitizeChatHistory(
      recentStored
        .filter((m) => !(greetingText && m.role === 'ASSISTANT' && messageContent(m.content).trim() === greetingText))
        .map((m) => ({ role: m.role, content: stripSceneTags(messageContent(m.content)) })),
    );
    const allMessages = sanitizeChatHistory(
      isRegenerate
        ? liveStored.map((m) => ({ role: m.role, content: m.content, deleted: m.deleted }))
        : [...liveStored.map((m) => ({ role: m.role, content: m.content, deleted: m.deleted })), { role: 'user', content }],
    );
    // Fresh sends append the new user line; regenerations already include that turn in history.
    const historyWithUser = isRegenerate
      ? historyForModel
      : [...historyForModel, { role: 'user', content: messageContent(content) }];
    // Sliding window: send the system prompt, summary, and only the newest turns verbatim.
    // The window scales with the plan (bounded by the documented hard cap) so higher tiers keep
    // more live dialogue, while the rolling summary carries everything older.
    const liveWindow = Math.max(
      LIVE_WINDOW_MESSAGES,
      Math.min(HISTORY_MESSAGE_LIMIT * 2, policy.historyTurns * 2),
    );
    const windowedHistory = windowForModel(historyWithUser, liveWindow);
    const payload = assembleTierPayload(systemPrompt, windowedHistory, policy);
    const contextMessages = payload.messages.filter((message) => message.role === 'system' || message.content.trim());
    const turnUsage = resolveChatContext(
      contextMessages.filter((message) => message.role !== 'system'),
      definitionTokens,
    );
    const inputTokens = turnUsage.sent_tokens;

    // Raw vs. optimized input tokens, so the savings are verifiable in the server log.
    const rawPromptTokens =
      estimateTokens(builtPrompt.staticPrefix) + estimateTokens(builtPrompt.dynamicTail) +
      historyForModel.reduce((sum, message) => sum + estimateTokens(message.content), 0);
    const loreEntryCount = books.reduce((sum, book) => sum + book.entries.length, 0);
    const loreKeptCount = loreText ? loreText.split('\n\n').filter(Boolean).length : 0;
    reportTokenSavings({
      sessionId,
      rawTokens: rawPromptTokens,
      optimizedTokens: inputTokens,
      rawMessages: historyForModel.length,
      optimizedMessages: windowedHistory.length,
      loreRaw: loreEntryCount,
      loreKept: loreKeptCount,
      summaryTokens: estimateTokens(priorSummary),
      personaHeavy,
    });

    // Cacheable OpenRouter system blocks: static prefix carries the breakpoint, dynamic tail does not.
    const cacheSessionId = openRouterSessionId(sessionId);
    const systemBlocks = cacheableSystemBlocks(builtPrompt.staticPrefix, builtPrompt.dynamicTail);

    // Persist the resolved provider/model so the session stays in sync.
    // One-off VLM turns must not overwrite the session's fast text model.
    if (!useVlmTurn && (useModel !== session.model || provider !== session.provider)) {
      await prisma.chatSession.update({
        where: { id: sessionId },
        data: { model: useModel, provider },
      });
    }

    // Plan routing queue: Free = standard, Plus = fast, Premium = priority, Ultimate/admin = top priority.
    const lane = laneFor(viewer.tier, viewer.isAdmin);
    let slot: Awaited<ReturnType<typeof acquireSlot>>;
    try {
      slot = await acquireSlot(lane);
    } catch (qErr) {
      if (qErr instanceof QueueTimeoutError) {
        if (!isRegenerate) {
          await prisma.message.deleteMany({ where: { sessionId, index: nextIndex, role: 'USER' } }).catch(() => {});
        }
        if (charged) await refundCredit(viewer, chargedAmount).catch(() => {});
        charged = false;
        await textSlot?.release();
        return new Response(JSON.stringify({ error: qErr.message, code: 'QUEUE_BUSY' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      }
      throw qErr;
    }
    const releaseSlot = slot.release;

    // Create LLM stream
    let llmStream: ReadableStream<Uint8Array>;
    try {
      llmStream = createLLMStream({
      messages: contextMessages,
      model: useModel,
      provider,
      config: providerConfig as any,
      settings: llmSettings as any,
      forbiddenWords: wordList(genSettings?.forbiddenWords),
      images: personaImages,
      userName,
      systemBlocks,
      sessionId: cacheSessionId,
      });
    } catch (e) {
      releaseSlot();
      throw e;
    }

    // Transform: collect full response and save to DB after stream ends
    const reader = llmStream.getReader();
    const decoder = new TextDecoder();
    let fullResponse = '';

    const responseStream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            releaseSlot();
            // Save assistant message to DB (post-response scripts run first)
            try {
              const spoken = stripPromptLeak(fullResponse);
              const finalResponse = trimIncompleteTail(applyScripts(spoken, scripts, 'POST'));
              if (!finalResponse.trim()) {
                controller.close();
                return;
              }
              const assistantIndex = isRegenerate ? nextIndex : nextIndex + 1;
              const savedAssistant = await prisma.message.create({
                data: {
                  sessionId,
                  role: 'ASSISTANT',
                  content: finalResponse,
                  model: useModel,
                  tokenCount: estimateTokens(finalResponse),
                  index: assistantIndex,
                },
              });
              void syncMessageToCloud(savedAssistant, viewer.user);
              if (swipeTurnId) {
                await bumpTextSwipeCount(swipeTurnId, sessionId, viewer.user.id).catch(() => {});
              }
              void commitWorldTurn(sessionId, content, finalResponse, {
                provider,
                model: useModel,
                apiKey: providerConfig.apiKey,
                baseUrl: providerConfig.baseUrl,
              });

              // Rolling memory: fold turns that fell out of the 12-message window into
              // `conversation_summary` (Supabase source of truth), then save it back.
              const finished = [...allMessages, { role: 'assistant', content: finalResponse }];
              void refreshConversationSummary({
                sessionId,
                owner: viewer.user,
                messages: finished,
                previous: priorSummary,
                upTo: conversationSummary.upTo,
                windowSize: liveWindow,
                charName,
                userName,
              });

              // Progression tracker: Heat (0–5) + custom meters, carried over when the reply omits a value.
              if (policy.statusTracking) try {
                await prisma.meterState.create({
                  data: {
                    sessionId,
                    messageIndex: nextIndex + 1,
                    metersJson: parseMeterValues(finalResponse, meters, latestMeters),
                  },
                });
              } catch { /* skip meter parsing errors */ }
            } catch (saveErr) {
              console.error('Failed to save assistant message:', saveErr);
              void logEvent({
                severity: 'ERROR',
                source: 'llm',
                message: saveErr instanceof Error ? saveErr.message : 'Failed to save assistant message',
                route: '/api/chat/stream',
                sessionId,
                userId: viewer.user.id,
                stack: saveErr instanceof Error ? saveErr.stack : '',
              });
            }
            controller.close();
            return;
          }
          const text = decoder.decode(value, { stream: true });
          fullResponse += text;
          controller.enqueue(value);
        } catch (err) {
          console.error('Stream error:', err);
          void logEvent({
            severity: 'ERROR',
            source: 'llm',
            message: err instanceof Error ? err.message : 'LLM stream failed',
            route: '/api/chat/stream',
            sessionId,
            userId: viewer.user.id,
            stack: err instanceof Error ? err.stack : '',
          });
          releaseSlot();
          controller.error(err);
        }
      },
      cancel(reason) {
        releaseSlot();
        return reader.cancel(reason).catch(() => {});
      },
    });

    await textSlot?.release();
    return new Response(responseStream, {
      headers: {
        'X-Provider': provider,
        'X-Model': useModel,
        'X-Model-Downgraded': modelDowngraded ? '1' : '0',
        'X-Payload-Mode': policy.mode,
        'X-Payload-Input-Tokens': String(inputTokens),
        'X-Payload-System-Tokens': String(turnUsage.definition_tokens),
        'X-Sent-Tokens': String(turnUsage.sent_tokens),
        'X-Recent-History-Tokens': String(turnUsage.recent_history_tokens),
        'X-Payload-History-Messages': String(contextMessages.filter((m) => m.role !== 'system').length),
        'X-Payload-Max-Output': String(policy.maxOutputTokens),
        'X-Payload-Context-Cap': String(policy.contextCap),
        'X-Payload-Purged': String(payload.purged),
        'X-Queue-Lane': lane,
        'X-Queue-Wait-Ms': String(slot.waitedMs),
        'X-User-Message-Id': savedUserMessage.id,
        'X-Credits-Charged': String(chargedAmount),
        'X-Regenerate': isRegenerate ? '1' : '0',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (err: any) {
    console.error('Chat stream error:', err);
    void logEvent({
      severity: 'ERROR',
      source: 'llm',
      message: err?.message ?? 'Stream failed',
      route: '/api/chat/stream',
      sessionId,
      userId: viewer.user.id,
      stack: err?.stack,
    });
    if (charged) await refundCredit(viewer, chargedAmount).catch(() => {});
    await textSlot?.release();
    return new Response(JSON.stringify({ error: err?.message ?? 'Stream failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
