// Custom build (P4): the Progress lines — a project, branches to its tasks, six points each — as plain markup.
// The Mac and the phone page draw this same file; it reads no data and only says what was pressed.
import { useId, useState, type JSX } from 'react'
import type { HqProgress, HqProgressPoint, HqProgressProject, HqProgressTask } from '../hq-progress'
import { hqProgressLines } from './hq-progress-colors'
import type { HqProgressWords } from './hq-progress-words'

type Actions = {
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

function TaskLine({ task, ...actions }: Actions & { task: HqProgressTask }): JSX.Element {
  const { words, onOpenReport } = actions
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
        {report ? (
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
  ...actions
}: Actions & { label: string; tasks: readonly HqProgressTask[] }): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (tasks.length === 0) {
    return null
  }
  return (
    <>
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

function ProjectLine({
  project,
  line,
  ...actions
}: Actions & { project: HqProgressProject; line: number | undefined }): JSX.Element {
  const { words } = actions
  const id = useId()
  return (
    <section className="hqg-project" data-line={line} aria-labelledby={id}>
      <h3 id={id}>{project.name ?? words.noProject}</h3>
      {project.tasks.length > 0 ? (
        <ul className="hqg-tasks">
          {project.tasks.map((task) => (
            <TaskLine key={task.key} task={task} {...actions} />
          ))}
        </ul>
      ) : null}
      <Folded
        label={words.accepted(project.accepted.length)}
        tasks={project.accepted}
        {...actions}
      />
      <Folded
        label={words.unrecorded(project.unrecorded.length)}
        tasks={project.unrecorded}
        {...actions}
      />
    </section>
  )
}

export function HqPlusProgress({
  progress,
  ...actions
}: Actions & { progress: HqProgress }): JSX.Element {
  const { words } = actions
  const { projects, chatsWithoutTask, lastAt } = progress
  const lines = hqProgressLines(projects.map((project) => project.key))
  const stages = projects
    .flatMap(({ tasks, accepted, unrecorded }) => [...tasks, ...accepted, ...unrecorded])
    .at(0)?.points
  return (
    <div className="hqg">
      {stages ? (
        // Hidden from a screen reader: every point says its stage itself.
        <div className="hqg-stages" aria-hidden="true">
          {stages.map(({ stage }) => (
            <span key={stage}>{words.stages[stage]}</span>
          ))}
        </div>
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
