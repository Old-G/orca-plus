// Custom build (P4): the Progress lines — a project, branches to its tasks, six points each — as plain markup.
// The Mac and the phone page draw this same file; it reads no data and only says what was pressed.
import { useId, useState, type JSX } from 'react'
import {
  HQ_PROGRESS_STAGES,
  type HqProgress,
  type HqProgressClosed,
  type HqProgressPoint,
  type HqProgressProject,
  type HqProgressTask
} from '../hq-progress'
import { hqProgressLines } from './hq-progress-colors'
import type { HqProgressDoneWords, HqProgressWords } from './hq-progress-words'

/** The owner's hand on the tasks. Without it the lines are only read; without a press its button is not drawn. */
export type HqProgressOwner = {
  words: HqProgressDoneWords
  /** Keys of the tasks whose press is on its way. */
  busy: ReadonlySet<string>
  onOpenTask: (task: HqProgressTask) => void
  onDone?: (tasks: readonly HqProgressTask[]) => void
  onReturn?: (tasks: readonly HqProgressTask[]) => void
}

type Actions = {
  owner?: HqProgressOwner
  words: HqProgressWords
  /** Its chat, or its page when there is no chat. Never called for a point with neither. */
  onOpenPoint: (point: HqProgressPoint, task: HqProgressTask) => void
  onOpenReport: (report: string, task: HqProgressTask) => void
}

function Point({
  point,
  task,
  words,
  onOpenPoint
}: Actions & { point: HqProgressPoint; task: HqProgressTask }): JSX.Element {
  const label = `${words.stages[point.stage]}: ${words.states[point.state]}`
  const opens = point.chat !== null || point.page !== null
  return (
    <button
      type="button"
      className="hqg-point"
      data-state={point.state}
      // Why not `disabled`: the keyboard still has to reach it to hear the stage and its state.
      aria-disabled={!opens}
      aria-label={label}
      title={point.evidence ? `${label}\n${point.evidence}` : label}
      onClick={() => opens && onOpenPoint(point, task)}
    >
      <i aria-hidden="true" />
    </button>
  )
}

function OwnerButton({
  tasks,
  owner,
  label,
  children
}: {
  tasks: readonly HqProgressTask[]
  owner: HqProgressOwner
  label: string
  children: string
}): JSX.Element | null {
  const back = tasks[0]?.stage === 'accepted'
  const press = back ? owner.onReturn : owner.onDone
  if (!press) {
    return null
  }
  return (
    <button
      type="button"
      className="hqg-done"
      data-back={back || undefined}
      aria-label={label}
      title={label}
      disabled={tasks.some((task) => owner.busy.has(task.key))}
      onClick={() => press(tasks)}
    >
      {children}
    </button>
  )
}

function TaskLine({ task, ...actions }: Actions & { task: HqProgressTask }): JSX.Element {
  const { words, onOpenReport, owner } = actions
  const { caption, report, stage } = task
  const title = task.title ?? words.noTitle
  const place = task.points.findIndex((point) => point.stage === stage) + 1
  return (
    <li
      className="hqg-task"
      data-group={task.group}
      data-unfinished={task.labels.includes('not-finished') || undefined}
    >
      <div className="hqg-about">
        {owner ? (
          <span className="hqg-head">
            <button type="button" className="hqg-title" onClick={() => owner.onOpenTask(task)}>
              {title}
            </button>
            <OwnerButton
              tasks={[task]}
              owner={owner}
              label={(stage === 'accepted' ? owner.words.giveBackOf : owner.words.doneOf)(title)}
            >
              {stage === 'accepted' ? owner.words.giveBack : owner.words.done}
            </OwnerButton>
          </span>
        ) : report ? (
          <button
            type="button"
            className="hqg-title"
            title={words.openReport(title)}
            onClick={() => onOpenReport(report, task)}
          >
            {title}
          </button>
        ) : (
          <span className="hqg-title">{title}</span>
        )}
        {stage ? (
          <span className="hqg-now">{words.stageOf(words.stages[stage], place)}</span>
        ) : (
          <span className="hqg-unknown">
            {words.stageUnknown}
            {task.closedInPlan ? ` · ${words.closedInPlan}` : null}
          </span>
        )}
        {caption ? (
          <span className="hqg-caption">
            {caption.source === 'plan' ? words.planSays(caption.text) : caption.text}
          </span>
        ) : null}
        {task.labels.length > 0 || task.stalled ? (
          <span className="hqg-labels">
            {task.labels.map((label) => (
              <b key={label} data-label={label}>
                {words.labels[label]}
              </b>
            ))}
            {task.stalled ? <b data-label="stalled">{words.stalled}</b> : null}
          </span>
        ) : null}
      </div>
      <div className="hqg-track" role="group" aria-label={title}>
        {task.points.map((point) => (
          <Point key={point.stage} point={point} task={task} {...actions} />
        ))}
      </div>
    </li>
  )
}

/** Drawn only once opened: old plans hold over a thousand rows. */
function Folded({
  label,
  tasks,
  side,
  ...actions
}: Actions & {
  label: string
  tasks: readonly HqProgressTask[]
  /** Stands at the end of the line, pressed without opening it. */
  side?: JSX.Element | null
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (tasks.length === 0) {
    return null
  }
  const line = (
    <button
      type="button"
      className="hqg-fold"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}
    >
      <i aria-hidden="true" />
      {label}
    </button>
  )
  return (
    <>
      {side ? (
        <div className="hqg-closed">
          {line}
          {side}
        </div>
      ) : (
        line
      )}
      {open ? (
        <ul className="hqg-tasks" data-folded="true" id={id}>
          {tasks.map((task) => (
            <TaskLine key={task.key} task={task} {...actions} />
          ))}
        </ul>
      ) : null}
    </>
  )
}

/** Rows the plan calls done, or his own closed chats: one line for them all, until the owner's Done. */
function ClosedLine({
  closed: { title, tasks },
  owner,
  ...actions
}: Actions & { closed: HqProgressClosed; owner: HqProgressOwner }): JSX.Element {
  return (
    <Folded
      label={owner.words.closed(title ?? owner.words.chats, tasks.length)}
      tasks={tasks}
      side={
        <OwnerButton tasks={tasks} owner={owner} label={owner.words.doneAll(tasks.length)}>
          {owner.words.done}
        </OwnerButton>
      }
      owner={owner}
      {...actions}
    />
  )
}

/** Everything the owner said Done to, folded under all the projects; one press of Done — one return. */
export function HqPlusProgressAccepted({
  accepted,
  lines,
  owner,
  ...actions
}: Actions & {
  accepted: HqProgress['accepted']
  /** The colours of the projects still on the screen. */
  lines: ReadonlyMap<string, number>
  owner: HqProgressOwner
}): JSX.Element | null {
  const { words } = actions
  const [open, setOpen] = useState(false)
  const id = useId()
  const count = accepted.reduce((sum, { tasks }) => sum + tasks.length, 0)
  if (count === 0) {
    return null
  }
  return (
    <div className="hqg hqg-accepted">
      <button
        type="button"
        className="hqg-fold"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <i aria-hidden="true" />
        {words.accepted(count)}
      </button>
      {open ? (
        <div id={id}>
          {accepted.map(({ key, repoId, name, title, at, tasks }) => (
            <section key={key} className="hqg-project" data-line={lines.get(repoId)}>
              <div className="hqg-closed">
                <h4>{owner.words.acceptedAt(title ? `${name} · ${title}` : name, at)}</h4>
                {tasks.length > 1 ? (
                  <OwnerButton
                    tasks={tasks}
                    owner={owner}
                    label={owner.words.giveBackAll(tasks.length)}
                  >
                    {owner.words.giveBackAll(tasks.length)}
                  </OwnerButton>
                ) : null}
              </div>
              <ul className="hqg-tasks" data-folded="true">
                {tasks.map((task) => (
                  <TaskLine key={task.key} task={task} owner={owner} {...actions} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ProjectLine({
  project,
  line,
  ...actions
}: Actions & { project: HqProgressProject; line: number | undefined }): JSX.Element {
  const { words, owner } = actions
  const id = useId()
  // Without the owner's hand there is no Done to wait for: a closed row is a row like any other.
  const tasks = owner
    ? project.tasks
    : [...project.tasks, ...project.closed.flatMap((closed) => closed.tasks)]
  return (
    <section className="hqg-project" data-line={line} aria-labelledby={id}>
      <h3 id={id}>{project.name}</h3>
      {tasks.length > 0 ? (
        <ul className="hqg-tasks">
          {tasks.map((task) => (
            <TaskLine key={task.key} task={task} {...actions} />
          ))}
        </ul>
      ) : null}
      {owner ? (
        project.closed.map((closed) => (
          <ClosedLine key={closed.plan} closed={closed} {...actions} owner={owner} />
        ))
      ) : (
        <Folded
          label={words.accepted(project.accepted.length)}
          tasks={project.accepted}
          {...actions}
        />
      )}
      <Folded
        label={words.unrecorded(project.unrecorded.length)}
        tasks={project.unrecorded}
        {...actions}
      />
    </section>
  )
}

/** Hidden from a screen reader: every point says its stage itself. */
export function HqPlusProgressStages({ words }: Pick<Actions, 'words'>): JSX.Element {
  return (
    <div className="hqg-stages" aria-hidden="true">
      {HQ_PROGRESS_STAGES.map((stage) => (
        <span key={stage}>{words.stages[stage]}</span>
      ))}
    </div>
  )
}

export function HqPlusProgress({
  progress,
  lines: linesOfAll,
  bare = false,
  ...actions
}: Actions & {
  progress: HqProgress
  /** The colours, when these projects are only a part of what is on the screen. */
  lines?: ReadonlyMap<string, number>
  /** Without the stages on top or a word when it is empty. */
  bare?: boolean
}): JSX.Element {
  const { words } = actions
  const { projects, chatsWithoutTask, lastAt } = progress
  const lines = linesOfAll ?? hqProgressLines(projects.map((project) => project.key))
  return (
    <div className="hqg">
      {bare ? null : projects.length > 0 ? (
        <HqPlusProgressStages words={words} />
      ) : (
        <p className="hqg-note">{words.empty}</p>
      )}
      {projects.map((project) => (
        <ProjectLine
          key={project.key}
          project={project}
          line={lines.get(project.key)}
          {...actions}
        />
      ))}
      {chatsWithoutTask > 0 ? (
        <p className="hqg-note">{words.chatsWithoutTask(chatsWithoutTask)}</p>
      ) : null}
      {lastAt ? <p className="hqg-note">{words.lastRecord(lastAt)}</p> : null}
    </div>
  )
}
