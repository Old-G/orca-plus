import type { OgePart } from '../../kernel/part'
import { CHOICE_CARDS, CHOICE_MARKS, CHOICE_ROUTES } from './choice-sources'
import { CHOICES_MIGRATIONS, keepOwnAnswers } from './ledger'
import { verifyChoices } from './verify-choices'

export const choicesPart: OgePart = {
  row: 'l1',
  name: 'choices',
  migrations: CHOICES_MIGRATIONS,
  sources: [CHOICE_CARDS, CHOICE_ROUTES, CHOICE_MARKS],
  onPass: keepOwnAnswers,
  verify: verifyChoices
}
