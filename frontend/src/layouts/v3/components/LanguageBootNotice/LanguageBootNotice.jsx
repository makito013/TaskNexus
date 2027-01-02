import { useEffect } from 'react'
import { t } from '../../../../i18n/index.js'
import { languageName } from '../../../../i18n/languages.js'
import { useToast } from '../Toast/toastContext.js'

const reloadPage = () => window.location.reload()

// The app opened in pt-BR because the texts of `language` did not load. It stays until the person closes it, on any screen.
// On the first access the person may not read Portuguese, so it says it in English too. Trying again reloads the page; the
// choice stored on the device is untouched.
export default function LanguageBootNotice({ language, onRetry = reloadPage }) {
  const { push, dismiss } = useToast()
  useEffect(() => {
    const name = languageName(language)
    const id = push({
      kind: 'error',
      durationMs: null,
      text: (
        <>
          {t('shell:languageBoot.failed', { name })}{' '}
          <span lang="en">{t('shell:languageBoot.failedEnglish', { name })}</span>
        </>
      ),
      action: { label: t('shell:languageBoot.retry'), onSelect: onRetry },
    })
    return () => dismiss(id)
  }, [language, onRetry, push, dismiss])
  return null
}
