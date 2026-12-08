import { Phone } from 'lucide-react';
import { BUSINESS_PHONE } from '../content/business';

export function PhoneLink({ className = '', iconClassName = 'h-4 w-4' }: { className?: string; iconClassName?: string }) {
  return (
    <a href={BUSINESS_PHONE.href} className={`inline-flex w-fit items-center gap-2 whitespace-nowrap transition-colors ${className}`}>
      <Phone className={iconClassName} aria-hidden="true" />
      <span className="sr-only">Call </span>
      {BUSINESS_PHONE.display}
    </a>
  );
}
