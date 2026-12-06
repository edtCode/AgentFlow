import { useRef, useState } from 'react';

export function useCommand<T>() {
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<T>();
  async function run(action: () => Promise<T>) {
    if (active.current) return;
    active.current = true;
    setError(undefined);
    setResult(undefined);
    setPending(true);
    try {
      const value = await action();
      setResult(value);
      return value;
    } catch (cause) {
      setError(cause);
    } finally {
      active.current = false;
      setPending(false);
    }
  }
  return { pending, error, result, run };
}
