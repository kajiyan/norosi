import { useState, useEffect } from 'react';

/**
 * Custom hook for managing current time with automatic updates
 */
export const useCurrentTime = () => {
  const [currentTime, setCurrentTime] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  return currentTime;
};
