type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function getLogLevel(): LogLevel {
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem('NOROSI_LOG_LEVEL');
      if (stored && stored in LOG_LEVELS) return stored as LogLevel;
    } catch {
      // SecurityError in sandboxed iframes or privacy-restricted contexts
    }
  }
  return process.env.NODE_ENV === 'production' ? 'warn' : 'debug';
}

export function createLogger(namespace: string) {
  const prefix = `[${namespace}]`;

  const shouldLog = (level: LogLevel): boolean => {
    return LOG_LEVELS[level] >= LOG_LEVELS[getLogLevel()];
  };

  return {
    debug: (...args: unknown[]) => {
      if (shouldLog('debug')) console.log(prefix, ...args);
    },
    info: (...args: unknown[]) => {
      if (shouldLog('info')) console.log(prefix, ...args);
    },
    warn: (...args: unknown[]) => {
      if (shouldLog('warn')) console.warn(prefix, ...args);
    },
    error: (...args: unknown[]) => {
      if (shouldLog('error')) console.error(prefix, ...args);
    },
  };
}
