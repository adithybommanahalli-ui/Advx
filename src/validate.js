// Schema-driven property validation. Mirrors editable.json schema types.
// Same fn used by parser-adjacent tooling and the edit panel (embedded copy).

function validatePropertyValue(propSchema, value) {
  if (!propSchema) return null;
  switch (propSchema.type) {
    case "string":
      if (typeof value !== "string") return "must be text";
      if (propSchema.maxLength && value.length > propSchema.maxLength)
        return `must be \u2264 ${propSchema.maxLength} chars`;
      return null;
    case "number":
      if (typeof value !== "number" || Number.isNaN(value)) return "must be a number";
      if (propSchema.min != null && value < propSchema.min) return `must be \u2265 ${propSchema.min}`;
      if (propSchema.max != null && value > propSchema.max) return `must be \u2264 ${propSchema.max}`;
      return null;
    case "enum":
      if (!propSchema.options.includes(value)) return `must be one of ${propSchema.options.join(", ")}`;
      return null;
    case "color":
      if (!/^#[0-9A-Fa-f]{6}$/.test(value)) return "must be a hex color";
      return null;
    default:
      return null;
  }
}

function validateDraft(draft) {
  const props = draft.schema?.properties || {};
  const errors = {};
  const check = (key, value) => {
    const err = validatePropertyValue(props[key], value);
    if (err) errors[key] = err;
  };
  if (props.content) check("content", draft.content);
  if (props.fontFamily) check("fontFamily", draft.style.fontFamily);
  if (props.fontSize) check("fontSize", draft.style.fontSize);
  if (props.color) check("color", draft.style.color);
  if (props.animation) check("animation", draft.animation);
  return errors;
}

module.exports = { validatePropertyValue, validateDraft };
