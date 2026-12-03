interface WeatherDisplayProps {
  weatherId: number;
  source: 'api' | 'cache' | 'seasonal_default' | 'experiment_static';
}

const WEATHER_DESCRIPTIONS = {
  0: { name: 'Clear', icon: '☀️', description: 'Clear sky' },
  1: { name: 'Fair', icon: '🌤️', description: 'Mostly clear' },
  2: { name: 'Cloudy', icon: '☁️', description: 'Cloudy' },
  3: { name: 'Fog', icon: '🌫️', description: 'Foggy' },
  4: { name: 'Showers', icon: '🌦️', description: 'Light showers' },
  5: { name: 'Light rain', icon: '🌧️', description: 'Light rain' },
  6: { name: 'Rain', icon: '🌧️', description: 'Rain' },
  7: { name: 'Heavy rain', icon: '⛈️', description: 'Heavy rain' },
  8: { name: 'Torrential rain', icon: '⛈️', description: 'Extreme rain' },
  9: { name: 'Light thunderstorm', icon: '🌩️', description: 'Light thunderstorm' },
  10: { name: 'Thunderstorm', icon: '⛈️', description: 'Thunderstorm' },
  11: { name: 'Snow', icon: '🌨️', description: 'Snow' },
  12: { name: 'Haze / Smoke', icon: '🌫️', description: 'Haze/Smoke' },
  13: { name: 'Rain', icon: '🌧️', description: 'Rainy' },
} as const;

const SOURCE_LABELS = {
  api: {
    label: 'Real-time',
    color: 'text-green-600',
    icon: '🌐',
    ariaLabel: 'Sourced from real-time weather data',
    description: 'Latest weather information',
  },
  cache: {
    label: 'Cached',
    color: 'text-blue-600',
    icon: '💾',
    ariaLabel: 'Sourced from cached weather data',
    description: 'Recently fetched weather information',
  },
  seasonal_default: {
    label: 'Default',
    color: 'text-orange-600',
    icon: '📅',
    ariaLabel: 'Using seasonal default weather data',
    description: 'Seasonal average weather information',
  },
  // Experiment #169 (condition B): static NFT minted with colorIndex 13.
  experiment_static: {
    label: 'Static',
    color: 'text-stone-500',
    icon: '🔬',
    ariaLabel: 'Experiment static NFT (condition B)',
    description: 'Research condition B: static NFT (colorIndex 13)',
  },
} as const;

export function WeatherDisplay({ weatherId, source }: WeatherDisplayProps) {
  const weather = WEATHER_DESCRIPTIONS[weatherId as keyof typeof WEATHER_DESCRIPTIONS];
  const sourceInfo = SOURCE_LABELS[source];

  if (!weather || !sourceInfo) {
    return null;
  }

  return (
    <section
      className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-md border border-blue-200 dark:border-blue-800"
      role="region"
      aria-labelledby="weather-title"
      aria-describedby="weather-description weather-note"
    >
      <div className="flex items-center justify-between mb-2">
        <h3 id="weather-title" className="text-sm font-medium text-gray-700 dark:text-gray-300">
          Calculated weather
        </h3>
        <div
          className={`flex items-center gap-1 text-xs ${sourceInfo.color}`}
          aria-label={sourceInfo.ariaLabel}
          title={sourceInfo.description}
        >
          <span role="img" aria-label={`Data source: ${sourceInfo.label}`}>
            {sourceInfo.icon}
          </span>
          <span className="font-medium">{sourceInfo.label}</span>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div className="text-2xl" role="img" aria-label={`Weather icon: ${weather.name}`}>
          {weather.icon}
        </div>
        <div>
          <div id="weather-description" className="font-medium text-gray-900 dark:text-gray-100">
            <span className="sr-only">Current weather: </span>
            {weather.name} (ID: {weatherId})
          </div>
          <div className="text-xs text-gray-600 dark:text-gray-400" lang="en">
            {weather.description}
          </div>
        </div>
      </div>

      <div
        id="weather-note"
        className="mt-2 text-xs text-gray-500 dark:text-gray-400"
        role="note"
        aria-label="About how this weather data is used"
      >
        This weather data is automatically embedded into the NFT from the coordinates.
      </div>
    </section>
  );
}
