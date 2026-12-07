// Pure request builders and toast-restore coordinator for BacklotArchiveSheet.
import type { BacklotReqAction } from '#shared/backlot'
import { extractDryRunConfirmToken, type BacklotEnqueueOptions, type BacklotReqOutcome } from '~/backlot/reqQueue'
import { extractDryRunReportLines, extractRestoreRenamedFlag } from '~/backlot/castToml'

export interface BacklotQueueLike {
  enqueue: (action: BacklotReqAction, options?: BacklotEnqueueOptions) => Promise<BacklotReqOutcome>
}

export type ArchiveSheetMode = 'finish' | 'prune' | 'delete' | 'restore'

export function buildArchiveAction(input: {
  mode: ArchiveSheetMode
  studioId?: string
  reason?: string
  force?: boolean
  allFinished?: boolean
  archivedName?: string
  restoreName?: string
  dryRun: boolean
}): BacklotReqAction | null {
  if (input.mode === 'finish') {
    if (!input.studioId) return null
    return {
      kind: 'studio-finish',
      studio: input.studioId,
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      ...(input.force ? { force: true } : {}),
    }
  }
  if (input.mode === 'prune') {
    if (!input.allFinished && !input.studioId) return null
    return {
      kind: 'studio-prune',
      ...(input.allFinished ? { all_finished: true } : { studio: input.studioId! }),
      ...(input.dryRun ? { dry_run: true } : {}),
      ...(input.force ? { force: true } : {}),
    }
  }
  if (input.mode === 'delete') {
    if (!input.studioId) return null
    return {
      kind: 'studio-delete',
      studio: input.studioId,
      ...(input.dryRun ? { dry_run: true } : {}),
      ...(input.force ? { force: true } : {}),
    }
  }
  if (!input.archivedName) return null
  return {
    kind: 'studio-restore',
    archived: input.archivedName,
    ...(input.restoreName?.trim() ? { name: input.restoreName.trim() } : {}),
    ...(input.dryRun ? { dry_run: true } : {}),
  }
}

export async function runToastRestoreFlow(opts: {
  queue: BacklotQueueLike
  target: { machine?: string, session?: string }
  archivedName: string
  refresh: () => Promise<void>
  onError: (kind: 'dry' | 'commit', detail?: string) => void
  onRestored: (archivedName: string) => void
  onNeedsConfirm: (state: {
    archivedName: string
    payload: Record<string, unknown>
    lines: string[]
    token: string | null
  }) => void
}) {
  const dry = await opts.queue.enqueue(
    { kind: 'studio-restore', archived: opts.archivedName, dry_run: true },
    { machine: opts.target.machine, session: opts.target.session, as: 'user' },
  )
  const payload = (dry.result ?? {}) as Record<string, unknown>
  if (!dry.ok) {
    opts.onError('dry', dry.error)
    return
  }
  const renamed = extractRestoreRenamedFlag(payload)
  const token = extractDryRunConfirmToken(payload)
  if (renamed) {
    opts.onNeedsConfirm({
      archivedName: opts.archivedName,
      payload,
      lines: extractDryRunReportLines(payload),
      token,
    })
    return
  }
  const commit = await opts.queue.enqueue(
    { kind: 'studio-restore', archived: opts.archivedName },
    {
      machine: opts.target.machine,
      session: opts.target.session,
      dryRunResult: payload,
      dryRunRenamed: false,
      confirm_token: null,
      as: 'user',
    },
  )
  if (!commit.ok) {
    opts.onError('commit', commit.error)
    return
  }
  await opts.refresh()
  opts.onRestored(opts.archivedName)
}
