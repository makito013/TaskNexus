// One option of a group of radios; the whole row is the touch target.
export function Choice({ name, label, checked, onSelect }) {
  return (
    <label className="v3-settings__switch v3-type-body">
      <input type="radio" name={name} checked={checked} onChange={onSelect} />
      <span>{label}</span>
    </label>
  )
}

export function UnsavedNotice() {
  return (
    <p role="alert" className="v3-type-body-sm v3-settings__error">
      Este navegador não salvou a escolha. Ela vale até você recarregar.
    </p>
  )
}
