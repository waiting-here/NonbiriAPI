import { useOptionalToast } from '@shared/components/Toast';
import { useEffect, useState } from 'react';

// Retire only this editor's confirmation on the next edit or navigation.
export function useSaveNotice() {
  const toast = useOptionalToast();
  const [saved, setSaved] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!toast || !saved) return;
    const id = toast.push({ message: saved.message, tone: 'success' });
    return () => toast.dismiss(id);
  }, [saved, toast]);
  return {
    show: (message: string) => setSaved({ message }),
    dismiss: () => setSaved(null),
  };
}
