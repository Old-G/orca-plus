// Every row already has its line here: fill the part's own folder, this file needs no edit.
import type { OgePart } from '../kernel/part'
import { addressPart } from './address/part'
import { choicesPart } from './choices/part'
import { dispatchPart } from './dispatch/part'
import { externalPart, measurePart } from './measure/part'
import { proofPart } from './proof/part'
import { sendingPart } from './sending/part'
import { servePart } from './serve/part'
import { shadowPart } from './shadow/part'
import { talksPart } from './talks/part'
import { worksPart } from './works/part'

export const OGE_PARTS: readonly OgePart[] = [
  worksPart,
  talksPart,
  addressPart,
  sendingPart,
  dispatchPart,
  proofPart,
  servePart,
  shadowPart,
  // After works, talks and address: it copies what they answered.
  choicesPart,
  measurePart,
  externalPart
]
