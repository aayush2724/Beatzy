import { useCallback, useRef, useState } from 'react';

// The prior remote model/WASM loader is disabled pending artifact qualification.
// Keep the existing hook contract without requesting camera access or network data.
export default function useHandTracking() {
  const videoRef = useRef(null);
  const [error, setError] = useState('Hand tracking unavailable: model and WASM assets are not qualified.');
  const start = useCallback(async () => {
    setError('Hand tracking unavailable: model and WASM assets are not qualified.');
  }, []);
  const stop = useCallback(() => {}, []);
  return { videoRef, landmarks: null, isReady: false, error, start, stop,
    isPinching: false, isFist: false };
}
