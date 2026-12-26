// «→ project» on a card: the likeliest project first, what its press would do, then the rest of them.
import { useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  HQ_CARD_PARTS_MAX,
  type HqProjectLeadState
} from '../../../../../shared/hq-send-to-project'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { HqPlusProjectChoice } from './HqPlusProjectChoice'
import { hqPlusSeveralLeads, type HqPlusProjectPick } from './hq-plus-project-send'
import type { HqPlusProjectOffers } from './use-hq-plus-project-offers'

function hintOf(state: HqProjectLeadState | undefined): string | null {
  switch (state?.state) {
    case 'open':
      return translate('auto.hqPlus.project.hintOpen', 'Its lead is open and gets the message.')
    case 'new':
      return translate(
        'auto.hqPlus.project.hintNew',
        'No open lead: a new chat starts and leads the project.'
      )
    case 'opening':
      return translate(
        'auto.hqPlus.project.hintOpening',
        'Its lead is opening and gets the message once it is ready.'
      )
    case 'blocked':
      return translate('auto.hqPlus.project.hintBlocked', 'Cannot send now: {{why}}', {
        why: state.error
      })
    default:
      return null
  }
}

/** Every project but HQ itself, by name; read when the list is opened. */
async function allProjects(): Promise<HqPlusProjectPick[]> {
  const read = await window.api.hqProjects.list()
  if (!read.ok) {
    throw new Error(read.error)
  }
  const { repos, settings } = useAppStore.getState()
  const names = new Map(repos.map((repo) => [repo.id, repo]))
  return read.pages
    .filter(({ repoId }) => !settings?.hqPath || names.get(repoId)?.path !== settings.hqPath)
    .map(({ slug, repoId }) => ({ slug, name: names.get(repoId)?.displayName ?? slug }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function HqPlusProjectSend({
  item,
  offers: { projects, states, refresh },
  busy = false,
  popup,
  onProject,
  onProjects
}: {
  item: PulseInboxItem
  offers: HqPlusProjectOffers
  busy?: boolean
  /** Set on the bell's popup: its look, and the layer its list opens in. */
  popup?: { portal: HTMLElement | null }
  /** `lead`: the chat picked among several open leads; main sends only while it leads the project. */
  onProject: (project: HqPlusProjectPick, lead?: string) => void
  /** Two or three projects at once; offered only where the router named more than one. */
  onProjects: (projects: HqPlusProjectPick[]) => void
}): React.JSX.Element | null {
  const [all, setAll] = useState<HqPlusProjectPick[] | string | null>(null)
  /** Set while he marks several projects; the marks send nothing by themselves. */
  const [marked, setMarked] = useState<HqPlusProjectPick[] | null>(null)
  const [first] = projects
  if (!first) {
    return null
  }
  const stateOf = (slug: string) => states.find((one) => one.slug === slug)
  const main = stateOf(first.slug)
  const hint = hintOf(main)
  const several =
    hqPlusSeveralLeads(item) ??
    (main?.state === 'blocked' && main.leads?.length ? { project: first, leads: main.leads } : null)
  const look = { popup: !!popup, disabled: busy }
  const row = popup ? 'flex flex-wrap items-center gap-1' : 'hqr-acts'
  const line = popup ? 'text-xs text-muted-foreground' : 'hqr-why'
  const canMark = projects.length > 1 && !!window.api.pulseBell.sendIntakeToProjects
  const shownProjects: readonly HqPlusProjectPick[] = [
    ...projects,
    ...(marked ?? []).filter(({ slug }) => projects.every((one) => one.slug !== slug))
  ]
  const isMarked = (slug: string): boolean => !!marked?.some((one) => one.slug === slug)
  const press = ({ slug, name }: HqPlusProjectPick): void => {
    if (!marked) {
      onProject({ slug, name })
    } else if (isMarked(slug)) {
      setMarked(marked.filter((one) => one.slug !== slug))
    } else if (marked.length < HQ_CARD_PARTS_MAX) {
      setMarked([...marked, { slug, name }])
    }
  }
  const loadAll = (): void => {
    setAll(null)
    void allProjects().then(setAll, (error: unknown) =>
      setAll(error instanceof Error ? error.message : String(error))
    )
  }
  return (
    <div className="flex flex-col gap-1.5" onPointerEnter={refresh}>
      <div className={row}>
        {shownProjects.map((project) => (
          <HqPlusProjectChoice
            key={project.slug}
            {...look}
            primary={
              marked ? isMarked(project.slug) : project === first && main?.state !== 'blocked'
            }
            aria-pressed={marked ? isMarked(project.slug) : undefined}
            title={hintOf(stateOf(project.slug)) ?? undefined}
            onClick={() => press(project)}
          >
            {`→ ${project.name}`}
          </HqPlusProjectChoice>
        ))}
        <DropdownMenu onOpenChange={(open) => open && loadAll()}>
          <DropdownMenuTrigger asChild>
            <HqPlusProjectChoice {...look}>
              {translate('auto.hqPlus.project.other', 'other…')}
            </HqPlusProjectChoice>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className={popup ? undefined : 'hq-plus-pop'}
            portalContainer={popup?.portal}
          >
            {Array.isArray(all) && all.length > 0 ? (
              all.map((project) => (
                <DropdownMenuItem key={project.slug} onSelect={() => press(project)}>
                  {project.name}
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>
                {all === null
                  ? translate('auto.hqPlus.project.loading', 'Loading projects…')
                  : typeof all === 'string'
                    ? all
                    : translate('auto.hqPlus.project.none', 'No projects in HQ')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {canMark ? (
          <HqPlusProjectChoice
            {...look}
            aria-pressed={!!marked}
            onClick={() => setMarked(marked ? null : [])}
          >
            {translate('auto.hqPlus.project.several', 'several…')}
          </HqPlusProjectChoice>
        ) : null}
        {marked ? (
          <HqPlusProjectChoice
            {...look}
            primary
            disabled={busy || marked.length < 2}
            onClick={() => onProjects(marked)}
          >
            {marked.length < 2
              ? translate('auto.hqPlus.project.sendToSeveral', 'Send to projects')
              : translate('auto.hqPlus.project.sendTo', 'Send to {{count}} projects', {
                  count: marked.length
                })}
          </HqPlusProjectChoice>
        ) : null}
      </div>
      {marked ? (
        <p className={line}>
          {translate(
            'auto.hqPlus.project.markHint',
            'Mark two or three projects: each lead gets the whole message and is told which part is theirs.'
          )}
        </p>
      ) : hint ? (
        <p className={line}>{hint}</p>
      ) : null}
      {several && !marked ? (
        <div className={row}>
          <span className={line}>
            {translate('auto.hqPlus.project.pickLead', 'Open leads of «{{name}}», send to:', {
              name: several.project.name
            })}
          </span>
          {several.leads.map((lead) => (
            <HqPlusProjectChoice
              key={lead.sessionId}
              {...look}
              onClick={() => onProject(several.project, lead.sessionId)}
            >
              {lead.name}
            </HqPlusProjectChoice>
          ))}
        </div>
      ) : null}
    </div>
  )
}
