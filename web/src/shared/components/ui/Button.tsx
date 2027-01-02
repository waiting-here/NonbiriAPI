import type { ComponentProps } from 'react';

export type ButtonVariant =
  'primary' | 'secondary' | 'danger' | 'danger-outline' | 'ghost' | 'link';

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: 'sm';
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size,
  block,
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      {...props}
      className={[
        'nb-btn',
        `nb-btn--${variant}`,
        size ? `nb-btn--${size}` : '',
        block ? 'nb-btn--block' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

// Keep a retry focused while a failed background read is being refreshed.
// A fast failure can re-enable the button before Enter is released.
export function RetryButton({
  pending,
  onClick,
  ...props
}: Omit<ButtonProps, 'onKeyDown'> & { pending?: boolean }) {
  return (
    <Button
      {...props}
      className={['nb-btn--retry', props.className].filter(Boolean).join(' ')}
      aria-busy={pending}
      aria-disabled={pending}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
      onClick={pending ? undefined : onClick}
    />
  );
}
