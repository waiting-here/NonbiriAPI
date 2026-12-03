import type { AnchorHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router';
import type { ButtonVariant } from '@shared/components/ui';

function composeButtonClass(
  variant: ButtonVariant = 'secondary',
  size?: 'sm',
  block?: boolean,
  className?: string,
): string {
  return [
    'nb-btn',
    `nb-btn--${variant}`,
    size === 'sm' ? 'nb-btn--sm' : '',
    block ? 'nb-btn--block' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ButtonLinkProps extends LinkProps {
  variant?: ButtonVariant;
  size?: 'sm';
  block?: boolean;
}

export function ButtonLink({ variant, size, block, className, ...props }: ButtonLinkProps) {
  return <Link {...props} className={composeButtonClass(variant, size, block, className)} />;
}

export interface ButtonAnchorProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ButtonVariant;
  size?: 'sm';
  block?: boolean;
}

export function ButtonAnchor({ variant, size, block, className, ...props }: ButtonAnchorProps) {
  return <a {...props} className={composeButtonClass(variant, size, block, className)} />;
}
