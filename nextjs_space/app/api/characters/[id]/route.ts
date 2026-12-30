export const dynamic = "force-dynamic";
import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getViewer, unauthorized, forbidden, canEditCharacter, can, canViewNsfw, nsfwLocked } from '@/lib/access';
import { characterBrowseImpliesNsfw } from '@/lib/nsfw-notice';
import { rateCharacterContent, sfwViolationResponse } from '@/lib/content-rating';
import { adultCardsEnabled } from '@/lib/nsfw-account';
import { moderateGenerationText, logModerationFlag, moderationBlockedResponse } from '@/lib/trust-safety';
import { normalizeAudioUrl } from '@/lib/audio-url';
import { canViewCharacter, parseVisibility } from '@/lib/card-visibility';
import { deleteCharacterFromCloud, syncCharacterToCloud } from '@/lib/supabase/sync';
import { cardFirstMessage, savedFirstMessage, savedStaticField } from '@/lib/opening';
import { refreshCharacterVisual } from '@/lib/vision/vlm';
import { gateAvatarImage, avatarGateResponse, type ImageModerationResult } from '@/lib/vision/image-moderation';
import { scheduleGridCover } from '@/lib/grid-cover-store';
import { withVisualColumnRetry } from '@/lib/ensure-visual-columns';

function parseStoredTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((tag) => String(tag).trim().replace(/^#+/, '')).filter(Boolean);
  if (typeof value !== 'string' || !value.trim()) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parseStoredTags(parsed);
    } catch { /* comma list */ }
  }
  return trimmed.split(',').map((tag) => tag.trim().replace(/^#+/, '')).filter(Boolean);
}

/** Full record for the editor. Tags are returned as a list so the form can bind them. */
function presentCharacter(character: any, includeAudio: boolean) {
  return {
    ...character,
    nsfw: !!character.nsfw || characterBrowseImpliesNsfw(character),
    tags: parseStoredTags(character.tags),
    audioUrl: includeAudio ? character.audioUrl ?? '' : '',
    firstMessage: cardFirstMessage({ initialMessage: character.initialMessage }),
  };
}

/** Trimmed, '#'-stripped, case-insensitively de-duplicated tag list. */
function normalizeTags(tags: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const tag = String(t ?? '').trim().replace(/^#+/, '').slice(0, 40);
    if (tag && !seen.has(tag.toLowerCase())) { seen.add(tag.toLowerCase()); out.push(tag); }
  }
  return out.slice(0, 30);
}

/** Signed-in viewer allowed to modify character `id`, or the error Response. */
async function requireEditor(id: string) {
  const viewer = await getViewer();
  if (!viewer) return unauthorized();
  const c = await prisma.character.findUnique({ where: { id }, select: { ownerId: true } });
  if (!c) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!canEditCharacter(viewer, c)) return forbidden('Only the creator of this character can change it.');
  return viewer;
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const character = await withVisualColumnRetry(
      () => prisma.character.findUnique({ where: { id } }),
      null,
      'GET /api/characters/[id]',
    );
    if (!character) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const viewer = await getViewer();
    if (!canViewCharacter(viewer ? { isCreatorAdmin: viewer.isCreatorAdmin, userId: viewer.user.id } : null, character)) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const flagged = character.nsfw || characterBrowseImpliesNsfw(character);
    if (flagged && !(await adultCardsEnabled(viewer).catch(() => false))) return nsfwLocked();
    const includeAudio = !!viewer && canEditCharacter(viewer, character);
    return NextResponse.json(presentCharacter(character, includeAudio), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: any) {
    console.error('GET /api/characters/[id] error:', err);
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const viewer = await requireEditor(id);
    if (viewer instanceof Response) return viewer;
    const body = await request.json();
    const fullCard = body?.name !== undefined || body?.summary !== undefined || body?.personality !== undefined || body?.scenario !== undefined;
    const touchesRating = fullCard || typeof body?.nsfw === 'boolean' || body?.gallery !== undefined
      || body?.initialMessage !== undefined || body?.firstMessage !== undefined
      || body?.exampleDialogue !== undefined || body?.systemPrompt !== undefined || body?.creatorNotes !== undefined;

    let nsfwUpdate: boolean | undefined;
    let verdict: ImageModerationResult | null = null;
    const onVerdict = (v: ImageModerationResult) => { verdict = v; };
    if (touchesRating) {
      const existing = await prisma.character.findUnique({ where: { id } });
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const merged = {
        name: body?.name ?? existing.name,
        title: body?.title ?? existing.title,
        summary: body?.summary ?? existing.summary,
        personality: body?.personality ?? existing.personality,
        scenario: body?.scenario ?? existing.scenario,
        initialMessage: body?.initialMessage ?? body?.firstMessage ?? existing.initialMessage,
        exampleDialogue: body?.exampleDialogue ?? existing.exampleDialogue,
        creatorNotes: body?.creatorNotes ?? existing.creatorNotes,
        systemPrompt: body?.systemPrompt ?? existing.systemPrompt,
        tags: body?.tags ?? existing.tags,
        gallery: body?.gallery ?? existing.gallery,
      };
      const rating = rateCharacterContent(merged);
      const wantsNsfw = body?.nsfw === true;
      // Declaring SFW while the card still contains NSFW material is blocked before save.
      if (!wantsNsfw && rating.isNsfw) return sfwViolationResponse(rating);
      nsfwUpdate = wantsNsfw || rating.isNsfw;
      if (nsfwUpdate && !canViewNsfw(viewer)) return nsfwLocked();

      const prohibited = moderateGenerationText(
        merged.name, merged.summary, merged.personality, merged.scenario,
        merged.initialMessage, merged.exampleDialogue, merged.systemPrompt, merged.creatorNotes,
      );
      if (!prohibited.allowed) {
        await logModerationFlag({
          userId: viewer.user.id,
          route: '/api/characters/[id]',
          category: prohibited.category || 'illegal',
          matched: prohibited.matched,
        });
        return moderationBlockedResponse(prohibited);
      }

      const avatarUrl = body?.avatar !== undefined ? body.avatar : existing.avatar;
      const imageBlock = await gateAvatarImage({
        imageUrl: avatarUrl,
        wantsNsfw: !!nsfwUpdate,
        onVerdict,
      });
      if (imageBlock) {
        if (imageBlock.kind === 'underage') {
          await logModerationFlag({
            userId: viewer.user.id,
            route: '/api/characters/[id]',
            category: 'minors',
            matched: 'vlm_underage_multi_signal',
          });
        }
        return avatarGateResponse(imageBlock);
      }
    } else if (body?.avatar !== undefined && body.avatar) {
      // Avatar-only updates still run the VLM underage / SFW-nudity gate.
      const existing = await prisma.character.findUnique({ where: { id }, select: { nsfw: true } });
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const imageBlock = await gateAvatarImage({
        imageUrl: body.avatar,
        wantsNsfw: existing.nsfw === true,
        onVerdict,
      });
      if (imageBlock) {
        if (imageBlock.kind === 'underage') {
          await logModerationFlag({
            userId: viewer.user.id,
            route: '/api/characters/[id]',
            category: 'minors',
            matched: 'vlm_underage_multi_signal',
          });
        }
        return avatarGateResponse(imageBlock);
      }
    }

    const audioUrl = body?.audioUrl === undefined ? undefined : normalizeAudioUrl(body.audioUrl);
    if (audioUrl === '' && String(body?.audioUrl ?? '').trim()) {
      return NextResponse.json({ error: 'Use Choose audio to add an mp3. A computer file path is not saved.' }, { status: 400 });
    }
    const character = await prisma.character.update({
      where: { id },
      data: {
        name: body?.name,
        title: body?.title === undefined ? undefined : String(body.title).trim(),
        gallery: Array.isArray(body?.gallery) ? body.gallery : undefined,
        sceneImages: typeof body?.sceneImages === 'boolean' ? body.sceneImages : undefined,
        summary: savedStaticField(body, 'summary'),
        personality: savedStaticField(body, 'personality'),
        scenario: savedStaticField(body, 'scenario'),
        initialMessage: savedFirstMessage(body),
        exampleDialogue: body?.exampleDialogue,
        customRules: body?.customRules,
        systemPrompt: can(viewer, 'customPrompts') ? body?.systemPrompt : undefined,
        creatorNotes: body?.creatorNotes,
        tags: Array.isArray(body?.tags) ? normalizeTags(body.tags).join(', ') : undefined,
        avatar: body?.avatar === undefined ? undefined : body.avatar || null,
        banner: body?.banner === undefined ? undefined : body.banner || null,
        audioUrl,
        creator: body?.creator === undefined ? undefined : (String(body.creator).trim() || 'Anonymous'),
        nsfw: nsfwUpdate,
        visibility: body?.visibility === undefined ? undefined : (parseVisibility(body.visibility) ?? undefined),
        moderated: viewer.isCreatorAdmin && typeof body?.moderated === 'boolean' ? body.moderated : undefined,
      },
    });
    if (body?.avatar !== undefined) void refreshCharacterVisual(character.id, character.avatar);
    scheduleGridCover(character, verdict);
    revalidatePath(`/characters/${id}`);
    revalidatePath(`/characters/${id}/chat`);
    revalidatePath(`/characters/${id}/edit`);
    try {
      await syncCharacterToCloud(character, viewer.user);
    } catch (error) {
      console.error('Character cloud sync failed', error instanceof Error ? error.message : '');
      return NextResponse.json(
        { error: 'The card was saved, but Supabase did not store the bio, scenario, personality, and first message.' },
        { status: 502 },
      );
    }
    return NextResponse.json({ ...character, firstMessage: cardFirstMessage({ initialMessage: character.initialMessage }) }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: any) {
    console.error('PUT /api/characters/[id] error:', err);
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 });
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const viewer = await requireEditor(id);
    if (viewer instanceof Response) return viewer;
    await prisma.character.delete({ where: { id } });
    void deleteCharacterFromCloud(id, viewer.user);
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('DELETE /api/characters/[id] error:', err);
    return NextResponse.json({ error: err?.message ?? 'Failed' }, { status: 500 });
  }
}
