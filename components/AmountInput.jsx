import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeAmount } from '../utils/amount';

/**
 * Text-based amount input that:
 * - normalizes `,` to `.` (and accepts `,` as decimal separator in comma-decimal locales)
 * - allows only digits plus one decimal separator
 * - caps at 7 decimals
 * - blocks exponent/sign characters
 * - ignores mouse-wheel events so scrolling never changes the value
 * - exposes the value as a string via onChange
 */
export default function AmountInput({
  value = '',
  onChange,
  onBlur,
  className,
  placeholder,
  disabled,
  id,
  name,
  ...rest
}) {
  const { i18n } = useTranslation();
  const locale = i18n?.language;

  const handleChange = useCallback(
    (event) => {
      const normalized = normalizeAmount(event.target.value, locale);
      if (onChange) onChange(normalized);
    },
    [onChange, locale]
  );

  const handleWheel = useCallback((event) => {
    // Prevent scroll from mutating the field; blur to stop page scroll capture.
    event.currentTarget.blur();
  }, []);

  const handleKeyDown = useCallback((event) => {
    // Block exponent and sign characters explicitly.
    if (['e', 'E', '+', '-'].includes(event.key)) {
      event.preventDefault();
    }
  }, []);

  return (
    <input
      id={id}
      name={name}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      className={className}
      placeholder={placeholder}
      disabled={disabled}
      value={value}
      onChange={handleChange}
      onBlur={onBlur}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
}