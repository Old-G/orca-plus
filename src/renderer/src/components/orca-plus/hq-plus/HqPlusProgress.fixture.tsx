import type { JSX } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '../../../i18n/i18n'
import { useTranslate } from '../../../i18n/use-translate'
import { HqPlusProgress } from '../../../../../shared/hq-plus-views/HqPlusProgress'
import { hqProgressSample } from '../../../../../shared/hq-plus-views/hq-progress-sample'
import { hqProgressDoneWords, hqProgressWords } from './hq-progress-words'
import '../../../../../shared/hq-plus-views/hq-plus.css'
import '../../../../../shared/hq-plus-views/hq-plus-paper.css'
import '../../../../../shared/hq-plus-views/hq-plus-palette.css'
import '../../../../../shared/hq-plus-views/hq-plus-midnight.css'
import '../../../../../shared/hq-plus-views/hq-plus-calm.css'
import '../../../../../shared/hq-plus-views/hq-plus-progress.css'
import '../../../../../shared/hq-plus-views/hq-plus-phone.css'

type Part = 'top' | 'rest'
// The picture ends at 900 px, so a column goes in two.
const parts = {
  top: {
    projects: hqProgressSample.projects.slice(0, 2),
    accepted: [],
    chatsWithoutTask: 0,
    lastAt: null
  },
  rest: { ...hqProgressSample, projects: hqProgressSample.projects.slice(2) }
}

function Lines({ part, onPhone }: { part: Part; onPhone: boolean }): JSX.Element {
  const translate = useTranslate()
  return (
    <div
      className={onPhone ? 'hq-plus hqp-phone-rows' : 'hq-plus'}
      style={{ position: 'static', display: 'block', height: 'auto' }}
    >
      <HqPlusProgress
        progress={parts[part]}
        words={hqProgressWords(translate)}
        owner={
          onPhone
            ? { words: hqProgressDoneWords(translate), busy: new Set(), onOpenTask: () => {} }
            : undefined
        }
        onOpenPoint={() => {}}
        onOpenReport={() => {}}
      />
    </div>
  )
}

// 32: the frame's own padding.
const lines = (width: number, part: Part, folds = false) =>
  defineFixture({
    width: width + 32,
    render: () => <Lines part={part} onPhone={width === 390} />,
    interact: async (frame) => {
      // Why a loop: the provider may still be putting the first language in.
      for (let tries = 0; tries < 40 && !frame.textContent?.includes('Просьба'); tries += 1) {
        await setRendererUiLanguage('ru')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (folds) {
        frame.querySelectorAll<HTMLElement>('.hqg-fold').forEach((fold) => fold.click())
      }
    }
  })

export const phone = lines(390, 'top')
export const phoneRest = lines(390, 'rest')
export const column = lines(660, 'top')
export const columnRest = lines(660, 'rest')
export const wide = lines(1000, 'top')
export const wideRest = lines(1000, 'rest')
export const unfolded = lines(660, 'top', true)
