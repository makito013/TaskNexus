// "Backup" section of the Settings screen of the V2 (layouts/v2/ConfiguracaoV2.jsx), in the same shape as
// ProjectsRootSetting.jsx. The flow is the one of the V3: hooks/useBackupExport.js and hooks/useBackupImport.js.
import { useEffect, useId, useRef, useState } from 'react';
import { useBackupExport } from '../hooks/useBackupExport.js';
import { useBackupImport, useCanImport } from '../hooks/useBackupImport.js';
import { useFailedImport, useLastImport } from '../hooks/useLastImport.js';
import {
  DOWNLOAD_STARTED, EXPORT_INTRO, EXPORT_PRIVACY, FAILED_IMPORT_TEXT, FAILED_IMPORT_TITLE, IMPORT_INTRO, IMPORT_PASSWORD_HELP, LAST_IMPORT_TITLE,
  MAPPING_HELP, REPLACE_COPY, REPLACE_WARNING, RESTART_FALLBACK, automationNotices, countRows, exportMissingText, originText,
  passwordErrors, pathItemsText, reconfigureNotices, reviewNotices,
} from '../utils/backupText.js';
import { formatBytes } from '../features/viewer/viewerPaths.js';

const BORDER = '1px solid var(--v2-border, var(--border-strong, #2a2a2a))';
const TEXT = 'var(--v2-text, var(--text-primary, #e0e0e0))';
const DIM = 'var(--v2-text-dim, var(--text-secondary, #888888))';

const styles = {
  wrap: { padding: '12px 10px', borderTop: BORDER, display: 'flex', flexDirection: 'column', gap: '10px' },
  heading: {
    fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.08em',
    color: 'var(--v2-text-faint, var(--text-muted, #666666))', fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
  },
  part: { display: 'flex', flexDirection: 'column', gap: '10px', border: 0, margin: 0, padding: 0, minWidth: 0 },
  title: { fontSize: '13px', fontWeight: 600, color: TEXT },
  text: { fontSize: '12px', lineHeight: 1.4, color: DIM, overflowWrap: 'anywhere' },
  strong: { fontSize: '12px', lineHeight: 1.4, color: TEXT, overflowWrap: 'anywhere' },
  field: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
  input: {
    width: '100%', boxSizing: 'border-box', padding: '8px', borderRadius: '6px', border: BORDER,
    background: 'var(--v2-surface-2, var(--bg-surface-2, #141414))', color: TEXT, fontSize: '12px',
  },
  row: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
  button: {
    alignSelf: 'flex-start', padding: '8px 12px', borderRadius: '6px', border: BORDER, background: 'transparent',
    color: TEXT, fontSize: '12px', cursor: 'pointer',
  },
  notice: {
    display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px', borderRadius: '8px', border: BORDER,
    background: 'var(--v2-surface-2, var(--bg-surface-2, #141414))', fontSize: '12px', lineHeight: 1.4, color: TEXT,
    overflowWrap: 'anywhere',
  },
  progress: { width: '100%', accentColor: 'var(--v2-accent)' },
  error: { fontSize: '12px', lineHeight: 1.4, color: 'var(--v2-danger, var(--destructive, #ff3333))', overflowWrap: 'anywhere' },
};

function Field({ label, help, error, ...inputProps }) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, help ? `${id}-help` : null].filter(Boolean).join(' ');
  return (
    <div style={styles.field}>
      <label htmlFor={id} style={styles.strong}>{label}</label>
      <input id={id} style={styles.input} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy || undefined} {...inputProps} />
      {error && <div id={`${id}-error`} style={styles.error}>{error}</div>}
      {help && <div id={`${id}-help`} style={styles.text}>{help}</div>}
    </div>
  );
}

const Notices = ({ items }) => (items.length > 0
  ? <div style={styles.notice}>{items.map((text) => <div key={text}>{text}</div>)}</div>
  : null);

// The button that had the focus goes away with its step: the focus goes to the title of the part.
function PartTitle({ step, children }) {
  const ref = useRef(null);
  const shownRef = useRef(step);
  useEffect(() => {
    if (shownRef.current === step) return;
    shownRef.current = step;
    if (document.activeElement === document.body) ref.current?.focus();
  }, [step]);
  return <div ref={ref} role="heading" aria-level={3} tabIndex={-1} style={styles.title}>{children}</div>;
}

function ExportForm({ busy, onStart }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState({});
  const submit = (event) => {
    event.preventDefault();
    const found = passwordErrors(password, repeat);
    setErrors(found);
    if (!found.password && !found.repeat) onStart(password);
  };
  return (
    <form style={styles.part} noValidate onSubmit={submit}>
      <Field
        label="Senha do backup" type="password" autoComplete="new-password" value={password} disabled={busy}
        error={errors.password} help={EXPORT_PRIVACY}
        onChange={(event) => { setPassword(event.target.value); setErrors({}); }}
      />
      <Field
        label="Repita a senha" type="password" autoComplete="new-password" value={repeat} disabled={busy}
        error={errors.repeat} onChange={(event) => { setRepeat(event.target.value); setErrors({}); }}
      />
      <button type="submit" style={styles.button} disabled={busy}>{busy ? 'Iniciando…' : 'Gerar backup'}</button>
    </form>
  );
}

function ExportPart() {
  const { state, start, download, reset } = useBackupExport();
  const { status } = state;
  const step = status === 'starting' ? 'idle' : status;
  const said = { building: 'Gerando o backup…', ready: `Backup pronto (${formatBytes(state.sizeBytes)}). Ele fica no servidor por 15 minutos.`, downloaded: DOWNLOAD_STARTED }[status] ?? '';
  return (
    <section style={styles.part} aria-label="Exportar backup">
      <PartTitle step={step}>Exportar</PartTitle>
      {step === 'idle' && <div style={styles.text}>{EXPORT_INTRO}</div>}
      {step === 'idle' && <ExportForm busy={status === 'starting'} onStart={start} />}
      <div role="status" style={styles.strong}>{said}</div>
      {step === 'building' && <progress style={styles.progress} aria-label="Progresso do backup" max="1" value={state.progress} />}
      {step === 'ready' && state.missingFiles > 0 && <Notices items={[exportMissingText(state.missingFiles)]} />}
      {step === 'ready' && <button type="button" style={styles.button} onClick={download}>Baixar backup</button>}
      {step === 'downloaded' && <button type="button" style={styles.button} onClick={reset}>Gerar outro backup</button>}
      {state.error && <div role="alert" style={styles.error}>{state.error}</div>}
    </section>
  );
}

function ImportForm({ flow }) {
  const checking = flow.busy === 'check';
  return (
    <form style={styles.part} noValidate onSubmit={(event) => { event.preventDefault(); if (flow.file) flow.check(); }}>
      <div style={styles.text}>{IMPORT_INTRO}</div>
      {/* No `accept`: the picker of some phones would not let a .tnxbak be chosen. */}
      <Field
        label="Arquivo do backup (.tnxbak)" type="file" disabled={checking}
        help={flow.file ? `Escolhido: ${flow.file.name} (${formatBytes(flow.file.size)})` : undefined}
        onChange={(event) => flow.setFile(event.target.files[0] ?? null)}
      />
      <Field
        label="Senha do backup a importar" type="password" autoComplete="off" value={flow.password} disabled={checking}
        help={IMPORT_PASSWORD_HELP} onChange={(event) => flow.setPassword(event.target.value)}
      />
      <button type="submit" style={styles.button} disabled={checking || !flow.file}>
        {checking ? 'Enviando e conferindo…' : 'Conferir backup'}
      </button>
    </form>
  );
}

function ImportReview({ flow }) {
  const { review, rows, busy } = flow;
  const settings = Object.entries(review.settings);
  const askReplace = () => window.confirm(`${REPLACE_WARNING}\n\n${REPLACE_COPY}`);
  const importNow = async () => {
    if (flow.replaces && !askReplace()) return;
    const mustAsk = await flow.confirm({ confirmReplace: flow.replaces });
    if (mustAsk && askReplace()) await flow.confirm({ confirmReplace: true });
  };
  return (
    <>
      <div style={styles.strong}>{originText(review.manifest)}</div>
      <div style={styles.text}>{countRows(review.counts).map(([label, count]) => `${label}: ${count}`).join(' · ')}</div>
      <Notices items={reviewNotices(review)} />
      {rows.length > 0 && (
        <fieldset style={styles.part}>
          <legend style={styles.title}>Pastas do backup</legend>
          <div style={styles.text}>{MAPPING_HELP}</div>
          {rows.map((row) => (
            <Field
              key={row.from} label={row.from} type="text" autoComplete="off" spellCheck={false} autoCapitalize="none"
              placeholder="Nova pasta neste computador" value={row.to} disabled={busy !== null} error={row.error || undefined}
              help={row.group ? `${pathItemsText(row.group.items)}. ${row.group.exists_here ? 'Existe' : 'Não existe'} neste computador.` : undefined}
              onChange={(event) => flow.changeRow(row.from, event.target.value)}
            />
          ))}
        </fieldset>
      )}
      {settings.length > 0 && (
        <details style={styles.text}>
          <summary>Configurações do .env de origem (não são aplicadas)</summary>
          {settings.map(([name, value]) => <div key={name}>{`${name}=${value}`}</div>)}
        </details>
      )}
      <div style={styles.row}>
        <button type="button" style={styles.button} disabled={busy !== null} onClick={importNow}>
          {busy === 'confirm' ? 'Importando…' : 'Importar'}
        </button>
        <button type="button" style={styles.button} disabled={busy !== null} onClick={flow.discard}>Cancelar</button>
      </div>
    </>
  );
}

function ImportConfirmed({ flow }) {
  const { confirmed, review, busy } = flow;
  const discarded = confirmed.discarded_folders ?? [];
  return (
    <>
      <Notices items={['Falta reiniciar o servidor.', confirmed.restart_hint ?? RESTART_FALLBACK, ...reconfigureNotices(review), ...automationNotices(review)]} />
      {confirmed.pre_import_dir && <div style={styles.text}>{`Cópia dos dados atuais: ${confirmed.pre_import_dir}`}</div>}
      {discarded.length > 0 && (
        <div style={styles.text}>{`Pastas repetidas no mesmo projeto, descartadas: ${discarded.join(', ')}`}</div>
      )}
      <button type="button" style={styles.button} disabled={busy !== null} onClick={flow.discard}>
        {busy === 'discard' ? 'Desfazendo…' : 'Desfazer importação'}
      </button>
    </>
  );
}

const PHASE_TEXT = { form: '', review: 'Backup conferido. Revise antes de importar.', confirmed: 'Importação pronta.' };

function ImportPart() {
  const flow = useBackupImport();
  const { phase, message } = flow;
  return (
    <section style={styles.part} aria-label="Importar backup">
      <PartTitle step={phase}>Importar</PartTitle>
      <div role="status" style={styles.strong}>{message.result || PHASE_TEXT[phase]}</div>
      {phase === 'form' && <ImportForm flow={flow} />}
      {phase === 'review' && <ImportReview flow={flow} />}
      {phase === 'confirmed' && <ImportConfirmed flow={flow} />}
      {message.error && <div role="alert" style={styles.error}>{message.error}</div>}
    </section>
  );
}

// After the restart: what the import could not bring.
function LastImport() {
  const { lastImport, seen, dismiss } = useLastImport();
  const notices = lastImport && !seen ? reconfigureNotices(lastImport) : [];
  if (notices.length === 0) return null;
  return (
    <>
      <Notices items={[LAST_IMPORT_TITLE, ...notices]} />
      <button type="button" style={styles.button} onClick={dismiss}>Entendi</button>
    </>
  );
}

function FailedImport() {
  const { failed, dismiss } = useFailedImport();
  if (!failed) return null;
  return (
    <>
      <Notices items={[FAILED_IMPORT_TITLE, FAILED_IMPORT_TEXT]} />
      <button type="button" style={styles.button} onClick={dismiss}>Entendi</button>
    </>
  );
}

export function BackupSettings() {
  const canImport = useCanImport();
  return (
    <div style={styles.wrap}>
      <div style={styles.heading}>Backup</div>
      <FailedImport />
      <LastImport />
      <ExportPart />
      {canImport && <ImportPart />}
    </div>
  );
}
