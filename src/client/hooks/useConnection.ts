import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ShowConnection, type ConnectionSnapshot } from '../sync/connection';

/** One connection per mounted show screen, torn down on unmount. */
export function useShowConnection(showId: string, token: string | null): ShowConnection | null {
  const [connection, setConnection] = useState<ShowConnection | null>(null);
  useEffect(() => {
    if (!token) return;
    const next = new ShowConnection({ showId, token });
    setConnection(next);
    return () => {
      next.destroy();
      setConnection(null);
    };
  }, [showId, token]);
  return connection;
}

export function useConnectionState(connection: ShowConnection): ConnectionSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const off = connection.subscribe(() => onChange());
      return () => {
        off();
      };
    },
    [connection],
  );
  return useSyncExternalStore(subscribe, () => connection.state);
}
