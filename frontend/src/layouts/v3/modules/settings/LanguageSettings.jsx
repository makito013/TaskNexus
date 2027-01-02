import { useEffect, useRef, useState } from 'react'
import { changeLanguage, getLanguage, getLanguageBoot, t, Trans } from '../../../../i18n/index.js'
import { allowedLanguages, resolveLanguage } from '../../../../i18n/languagePreference.js'
import { LANGUAGES, languageName } from '../../../../i18n/languages.js'
import Button from '../../components/Button/Button.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'

// A fast download says nothing.
export const LOADING_TEXT_DELAY_MS = 200
// Left for the page that comes after the reload, which says the change and takes the focus back to the list. Read once.
export const CHANGED_STORAGE_KEY = 'tasknexus.v3.languageChanged'

const reloadPage = () => window.location.reload()

function leaveChangedMark(language) {
  try {
    window.sessionStorage.setItem(CHANGED_STORAGE_KEY, language)
  } catch {
    // Only the announcement is lost.
  }
}

function takeChangedMark() {
  try {
    const language = window.sessionStorage.getItem(CHANGED_STORAGE_KEY)
    window.sessionStorage.removeItem(CHANGED_STORAGE_KEY)
    return language
  } catch {
    return null
  }
}

// The app opened in pt-BR because this language did not load: the toast of the shell already said so out loud. Another choice
// made since then settles it, and this page still remembers the failure.
function problemOfBoot(languages) {
  const { language, failed } = getLanguageBoot()
  if (!failed || resolveLanguage() !== language || !languages.some(({ code }) => code === language)) return null
  return { reason: 'load_failed', language, failures: 1, silent: true }
}

// A name inside a sentence, read in its own language.
const spoken = (code) => <span lang={code} />

function GlobeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
    </svg>
  )
}

function LanguageList({ languages, reload }) {
  const announce = useAnnounce()
  const current = getLanguage()
  const [loading, setLoading] = useState(null)
  const [loadingIsSlow, setLoadingIsSlow] = useState(false)
  // { reason: 'load_failed' | 'not_saved', language, failures, silent }
  const [problem, setProblem] = useState(() => problemOfBoot(languages))
  const buttonsRef = useRef({})
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const changed = takeChangedMark()
    // The new language may have failed to load after the reload.
    if (changed === null || changed !== getLanguage()) return
    announce(t('settings:language.changed', { name: languageName(changed) }))
    buttonsRef.current[changed]?.focus()
  }, [announce])

  useEffect(() => {
    if (loading === null) return undefined
    const timer = setTimeout(() => setLoadingIsSlow(true), LOADING_TEXT_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setLoadingIsSlow(false)
    }
  }, [loading])

  // The language on the screen goes through here too: it is stored, and a change in progress is given up.
  const choose = async (language) => {
    const failures = problem?.reason === 'load_failed' && problem.language === language ? problem.failures : 0
    setProblem(null)
    setLoading(language === current ? null : language)
    const { ok, reason } = await changeLanguage(language, {
      // Whoever left this screen during the download must not have the page reloaded under another one.
      beforeReload: () => mountedRef.current,
      reload: () => {
        leaveChangedMark(language)
        reload()
      },
    })
    if (ok || reason === 'superseded') return
    setLoading(null)
    if (reason === 'load_failed') setProblem({ reason, language, failures: failures + 1 })
    if (reason === 'not_saved') setProblem({ reason, language })
  }

  const retry = () => {
    // This button goes away.
    buttonsRef.current[problem.language].focus()
    choose(problem.language)
  }

  return (
    <div>
      <fieldset className="v3-settings__choices" aria-busy={loading ? 'true' : undefined}>
        <legend className="v3-type-label v3-settings__language-legend"><GlobeIcon />{t('settings:language.title')}</legend>
        {languages.map(({ code, name }) => (
          <button
            key={code}
            ref={(node) => { buttonsRef.current[code] = node }}
            type="button"
            className="v3-settings__language-option v3-type-body"
            aria-pressed={code === current}
            onClick={() => choose(code)}
          >
            <span lang={code} className="v3-settings__language-name">{name}</span>
          </button>
        ))}
      </fieldset>
      {/* Always on the page: a region born with its text is not read. */}
      <p role="status" className="v3-type-body-sm v3-settings__help">
        {loading && loadingIsSlow ? (
          <Trans i18nKey="settings:language.loading" values={{ name: languageName(loading) }} components={{ 1: spoken(loading) }} />
        ) : null}
      </p>
      {problem ? (
        <div className="v3-settings__language-problem">
          <p role={problem.silent ? undefined : 'alert'} className="v3-type-body-sm v3-settings__error">
            {problem.reason === 'load_failed' ? (
              <Trans
                i18nKey="settings:language.failed"
                values={{ name: languageName(problem.language), current: languageName(current) }}
                components={{ 1: spoken(problem.language), 2: spoken(current) }}
              />
            ) : (
              <Trans i18nKey="settings:language.notSaved" values={{ current: languageName(current) }} components={{ 1: spoken(current) }} />
            )}
          </p>
          {/* A deploy with the page open changes the names of the files: only a reload gets the new ones. */}
          {problem.reason === 'load_failed' ? (
            <Button onClick={problem.failures > 1 ? reload : retry}>
              {problem.failures > 1 ? t('settings:language.reload') : t('settings:language.retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// The language of the app on this device. It only shows with more than one to choose: today, only with the preview on.
// The list is LANGUAGES, in its order: what is allowed includes the pseudo-language, which is not for people.
export default function LanguageSettings({ reload = reloadPage }) {
  const allowed = allowedLanguages()
  const languages = LANGUAGES.filter(({ code }) => allowed.includes(code))
  return languages.length > 1 ? <LanguageList languages={languages} reload={reload} /> : null
}
