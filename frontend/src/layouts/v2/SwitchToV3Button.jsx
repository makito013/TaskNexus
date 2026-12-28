// frontend/src/layouts/v2/SwitchToV3Button.jsx
//
// Transitional "Ir para a V3" switch. The V3 is the default layout; this tab is
// on the V2 because the V3 failed to load or the tab already had that choice, and
// this button takes it to the V3.
// The switch itself (clearing the tab's choice and reloading at "/") comes from
// the boot as `onSwitch` (boot/layoutChoice.js), so nothing here touches storage.
//
// Lives in the footer of the sidebar (desktop/tablet) and of the mobile menu,
// next to the appearance controls: global, always reachable and out of the way
// of the work area. `compact` is the collapsed-sidebar variant (68px column).

const ACCESSIBLE_NAME = 'Ir para a V3';

const styles = {
  wrap: (compact) => ({
    display: 'flex',
    justifyContent: 'center',
    padding: compact ? '8px 0 12px' : '0 10px 12px',
  }),
  button: (compact) => ({
    width: compact ? 'var(--touch-target, 44px)' : '100%',
    minHeight: 'var(--touch-target, 44px)',
    padding: compact ? 0 : '0 12px',
    borderRadius: '8px',
    border: '1px solid var(--v2-border)',
    background: 'transparent',
    color: 'var(--v2-text)',
    fontSize: compact ? '11px' : '12px',
    fontWeight: 600,
    cursor: 'pointer',
  }),
};

export function SwitchToV3Button({ onSwitch, compact = false }) {
  return (
    <div style={styles.wrap(compact)}>
      <button
        type="button"
        style={styles.button(compact)}
        onClick={onSwitch}
        aria-label={ACCESSIBLE_NAME}
        title="Abre a nova versão do TaskNexus nesta aba"
      >
        {compact ? 'V3' : `${ACCESSIBLE_NAME} →`}
      </button>
    </div>
  );
}
