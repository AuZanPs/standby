import { useEffect } from 'react';

export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · Standby` : 'Standby, the run of show that keeps running';
  }, [title]);
}
