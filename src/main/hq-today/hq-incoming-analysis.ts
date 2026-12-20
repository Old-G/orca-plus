import type { IncomingAnalysis, IncomingAnalysisInput } from '../../shared/hq-incoming-review'
import { reviewEvidence } from './hq-incoming-evidence-roots'

const services = { slack: 'Slack', clickup: 'ClickUp', gitlab: 'GitLab', unknown: 'источнике' }
const checkSource = {
  slack: 'Сверьте последнее сообщение с исходным вопросом в ветке Slack.',
  clickup: 'Сверьте комментарий с текущим описанием задачи в ClickUp.',
  gitlab: 'Сверьте запись с последней редакцией изменений в GitLab.',
  unknown: 'Проверьте, от кого и из какой переписки пришло сообщение.'
}
const restriction =
  /(?:^|[^\p{L}])(?:не|нет|нельзя|без|только|кроме|если|пока|запре\p{L}*|стоп|отмен\p{L}*|вместо|уточн\p{L}*|поправ\p{L}*|исправ\p{L}*|но|no|not|never|only|except|unless|until|if|but|instead|correction|actually|hold|wait|stop|[a-z]+n['’]t)(?!\p{L})/iu
const brief =
  /^(?:да|нет|ок(?:ей)?|ага|верно|соглас(?:ен|на|ны|овано)|yes|no|ok(?:ay)?|sure|yep|👍|✅)[.!\s]*$/iu
const unsafeText = /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u
const publication = /публик|публику|выкладыва|\b(?:post|publish|release)\b/iu
const waiting =
  /(?:жд[её]м|ожида[юе]|дожд[аёе]|пока нет)\s+ответ[а]?\s+(?:от\s+)?сервис|(?:waiting for|awaiting) (?:the )?service/iu
const version = /верси|редакци|коммит|\b(?:commit|revision|version|v\d+)/iu

function clean(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function quote(text: string | null, limit: number): string | null {
  if (!text || text.length > limit * 4) {
    return null
  }
  const value = clean(text)
  if (!value || value.length > limit || unsafeText.test(value)) {
    return null
  }
  return /[«»]/u.test(value) ? JSON.stringify(value) : `«${value}»`
}

// Never show an isolated first “yes” if a later condition would be lost.
function excerpt(text: string): string | null {
  const parts = clean(text).split(/(?<=[.!?])\s+/u)
  const important = parts.filter((line) => restriction.test(line))
  if (important.length) {
    return quote(important.join(' … '), 180)
  }
  const last = parts.at(-1)
  return last && !brief.test(last) ? quote(last, 180) : null
}

function readMessage({ author, original, question }: IncomingAnalysisInput) {
  const oversized = original.length > 16_384
  const raw = oversized ? '' : original.trim()
  const body = raw.startsWith(`${author}: `) ? raw.slice(author.length + 2) : raw
  // Slack's >>> quotes the rest of the message, including lines without a marker.
  const quoted = /^[ \t]*>/mu.test(body)
  const repeated = !!question && clean(body) === clean(question)
  const excerptLines = body.split(/^[ \t]*>>>/mu, 1)[0].split(/^[ \t]*>.*$/mu)
  const text = repeated ? '' : excerptLines.map(clean).filter(Boolean).join(' … ')
  const incomplete = oversized || !text || /…(?:\s|$)/u.test(body) || unsafeText.test(text)
  const full = quote(text, 180)
  const limited = restriction.test(text)
  return {
    words: full ?? (incomplete ? null : excerpt(text)),
    partial: quoted || repeated || incomplete || !full,
    echo: quoted || repeated,
    short: brief.test(text) || text.endsWith('(a reaction on the question, no text)'),
    publication: limited && publication.test(text),
    pending: waiting.test(text),
    version: version.test(text),
    limited
  }
}

function describe(
  input: IncomingAnalysisInput,
  linked: boolean,
  message: ReturnType<typeof readMessage>
) {
  const who = quote(input.author, 52)
  const topic = linked ? quote(input.question, 100) : null
  const from = who ? ` от ${who}` : ''
  const about = topic ? ` по вопросу ${topic}` : ''
  const label = message.echo ? 'Фрагмент без цитаты' : message.partial ? 'Фрагмент' : 'Сообщение'
  const source = `в ${services[input.provider]}${from}${about}`
  if (message.echo && !message.words) {
    return `Сообщение ${source} может быть цитатой из переписки.`
  }
  if (!message.words) {
    return `Сообщение ${source}. Для разбора нужен полный текст.`
  }
  return `${label} ${source} — ${message.words}`
}

function guidance(
  input: IncomingAnalysisInput,
  proof: ReturnType<typeof reviewEvidence>,
  message: ReturnType<typeof readMessage>
): [string, string?] {
  if (proof.conflict === 'work') {
    return ['В каком проекте записан исходный вопрос?', 'Нашлись одноимённые задачи.']
  }
  if (proof.conflict === 'assignment') {
    return ['Кому сейчас назначена задача по её карточке?', 'Есть разные варианты назначения.']
  }
  if (proof.conflict === 'question') {
    return ['На какой именно вопрос отвечает это сообщение?', 'Есть несколько возможных связей.']
  }
  if (proof.conflict === 'correction') {
    return [
      'Сверьте последнюю поправку с исходным вопросом.',
      'В истории есть исправление к прежнему ответу.'
    ]
  }
  if (message.echo) {
    return [
      'Сверьте с оригиналом, что автор добавил от себя.',
      'В сообщении может быть цитата из переписки.'
    ]
  }
  if (message.partial) {
    return [
      checkSource[input.provider],
      'В сводке нет полного текста. Проверьте все уточнения в источнике.'
    ]
  }
  if (message.short) {
    return [
      'К какой редакции вопроса относится короткий ответ?',
      'В ответе не указана версия вопроса.'
    ]
  }
  if (message.publication) {
    return [
      'Какое ограничение на публикацию действует сейчас?',
      'В сообщении могут быть условия публикации.'
    ]
  }
  if (message.pending) {
    return [
      'Проверьте в источнике, поступил ли уже ответ сервиса.',
      'Итог сервиса требует проверки.'
    ]
  }
  if (input.provider === 'gitlab' && message.version) {
    return [
      'К какой редакции изменений относится запись в GitLab?',
      'Текущая версия может отличаться.'
    ]
  }
  if (!proof.margins || !proof.linked) {
    return [
      checkSource[input.provider],
      input.question
        ? 'Связь с текущей редакцией вопроса требует проверки.'
        : 'Неясно, на какой вопрос отвечает сообщение.'
    ]
  }
  if (message.limited) {
    return [
      'Сверьте условия в ответе с исходным вопросом.',
      'В ответе может быть ограничение или поправка.'
    ]
  }
  if (!proof.work) {
    return ['В какой задаче записан этот вопрос?', 'Задача пока не подтверждена.']
  }
  const step = proof.plan ? quote(input.next, 100) : null
  const work = quote(input.work, 80)
  if (step) {
    return [`Как ответ меняет пункт плана ${step}?`]
  }
  return [
    work
      ? `Что осталось выяснить по задаче ${work}?`
      : 'Сверьте ответ с открытым вопросом в задаче.'
  ]
}

export function analyzeIncoming(input: IncomingAnalysisInput): IncomingAnalysis {
  const proof = reviewEvidence(input)
  const message = readMessage(input)
  const summary = describe(input, proof.linked, message)
  const [next, doubt] = guidance(input, proof, message)
  const reasons: string[] = []
  if (!message.partial && proof.margins && proof.conflict) {
    const [base, one, two] = proof.margins
    if (base <= 0) {
      reasons.push('Оснований выбрать одну версию недостаточно.')
    } else if (two < 0) {
      reasons.push('У другой версии есть отдельное основание вне этих записей.')
    } else if (one <= 0) {
      reasons.push('В основе разных версий есть общая запись.')
    }
  } else if (!message.partial && proof.linked && proof.margins) {
    if (!proof.work) {
      reasons.push('Сообщение связано с записью вопроса.')
    } else if (proof.margins[1] <= 0) {
      reasons.push('Связи с вопросом и задачей восходят к одной записи.')
    } else {
      reasons.push('Вопрос и карточка задачи дают отдельные основания для связи.')
    }
  }
  return { summary, next, reasons, ...(doubt ? { doubts: [doubt] } : {}) }
}
