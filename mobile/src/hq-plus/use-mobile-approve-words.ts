import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { mobileApproveWords } from './mobile-approve-copy'

/** Made anew on each draw, as the ages in it are. */
export const useMobileApproveWords = () =>
  mobileApproveWords(useMobileTranslation(), intlLocaleFor(useMobileUiLocale()))
