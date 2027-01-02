import type { ReactNode } from 'react';
import { Sheet } from '@shared/components/ui';
import { useInspectionFocus } from './useInspectionFocus';
import './inspection.css';

interface Props {
  selected: string | null;
  title: ReactNode;
  closeLabel: string;
  onClose: () => void;
  navigation?: ReactNode;
  detail: ReactNode;
  children: ReactNode;
}

/** Keep the filter, column widths and scroll anchor independent of the inspector. */
export function InspectionWorkspace({
  selected,
  title,
  closeLabel,
  onClose,
  navigation,
  detail,
  children,
}: Props) {
  const { list, record, originRef } = useInspectionFocus(selected);

  return (
    <div className="inspection-workspace">
      <div
        ref={list}
        tabIndex={-1}
        className="inspection-list"
        onFocusCapture={(event) => {
          const trigger = event.target.closest<HTMLElement>('[data-inspect-trigger]');
          if (trigger) originRef.current = trigger;
        }}
      >
        {children}
      </div>
      {selected && (
        <Sheet
          open
          title={title}
          size="lg"
          closeLabel={closeLabel}
          onClose={onClose}
          footer={navigation}
        >
          <div key={selected} ref={record} className="inspection-record" data-record={selected}>
            {detail}
          </div>
        </Sheet>
      )}
    </div>
  );
}
