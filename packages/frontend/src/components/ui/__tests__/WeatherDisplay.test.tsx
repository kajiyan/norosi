import React from 'react';
import { render, screen } from '@testing-library/react';
import { WeatherDisplay } from '../WeatherDisplay';

describe('WeatherDisplay', () => {
  describe('Basic rendering', () => {
    it('renders weather information correctly', () => {
      render(<WeatherDisplay weatherId={0} source="api" />);

      expect(screen.getByText('Calculated weather')).toBeInTheDocument();
      expect(screen.getByText('Clear (ID: 0)')).toBeInTheDocument();
      expect(screen.getByText('Clear sky')).toBeInTheDocument();
      expect(screen.getByText('Real-time')).toBeInTheDocument();
    });

    it('renders different weather types correctly', () => {
      const { rerender } = render(<WeatherDisplay weatherId={2} source="cache" />);

      expect(screen.getByText('Cloudy (ID: 2)')).toBeInTheDocument();
      expect(screen.getByText('Cloudy')).toBeInTheDocument();
      expect(screen.getByText('Cached')).toBeInTheDocument();

      rerender(<WeatherDisplay weatherId={11} source="seasonal_default" />);

      expect(screen.getByText('Snow (ID: 11)')).toBeInTheDocument();
      expect(screen.getByText('Snow')).toBeInTheDocument();
      expect(screen.getByText('Default')).toBeInTheDocument();
    });

    it('displays weather icons correctly', () => {
      render(<WeatherDisplay weatherId={0} source="api" />);

      expect(screen.getByRole('img', { name: 'Weather icon: Clear' })).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Data source: Real-time' })).toBeInTheDocument();
    });
  });

  describe('Data source indicators', () => {
    it('displays API source with correct styling and aria label', () => {
      render(<WeatherDisplay weatherId={1} source="api" />);

      const sourceElement = screen.getByLabelText('Sourced from real-time weather data');
      expect(sourceElement).toBeInTheDocument();
      expect(sourceElement).toHaveClass('text-green-600');
      expect(screen.getByText('Real-time')).toBeInTheDocument();
    });

    it('displays cache source with correct styling and aria label', () => {
      render(<WeatherDisplay weatherId={1} source="cache" />);

      const sourceElement = screen.getByLabelText('Sourced from cached weather data');
      expect(sourceElement).toBeInTheDocument();
      expect(sourceElement).toHaveClass('text-blue-600');
      expect(screen.getByText('Cached')).toBeInTheDocument();
    });

    it('displays seasonal default source with correct styling and aria label', () => {
      render(<WeatherDisplay weatherId={1} source="seasonal_default" />);

      const sourceElement = screen.getByLabelText('Using seasonal default weather data');
      expect(sourceElement).toBeInTheDocument();
      expect(sourceElement).toHaveClass('text-orange-600');
      expect(screen.getByText('Default')).toBeInTheDocument();
    });
  });

  describe('Accessibility features', () => {
    it('has proper ARIA structure', () => {
      render(<WeatherDisplay weatherId={5} source="api" />);

      expect(screen.getByRole('region')).toBeInTheDocument();
      expect(screen.getByLabelText(/Sourced from real-time weather data/)).toBeInTheDocument();
      expect(screen.getByRole('note')).toBeInTheDocument();
    });

    it('has proper heading and description relationships', () => {
      render(<WeatherDisplay weatherId={3} source="cache" />);

      const region = screen.getByRole('region');
      expect(region).toHaveAttribute('aria-labelledby', 'weather-title');
      expect(region).toHaveAttribute('aria-describedby', 'weather-description weather-note');

      expect(screen.getByRole('heading', { level: 3, name: 'Calculated weather' })).toHaveAttribute(
        'id',
        'weather-title',
      );
      expect(screen.getByText('Fog (ID: 3)')).toHaveAttribute('id', 'weather-description');
    });

    it('provides screen reader context for weather information', () => {
      render(<WeatherDisplay weatherId={8} source="api" />);

      expect(screen.getByText('Current weather:')).toHaveClass('sr-only');
      expect(
        screen.getByRole('img', { name: 'Weather icon: Torrential rain' }),
      ).toBeInTheDocument();
    });

    it('has proper language attributes for English descriptions', () => {
      render(<WeatherDisplay weatherId={7} source="api" />);

      const englishDescription = screen.getByText('Heavy rain');
      expect(englishDescription).toHaveAttribute('lang', 'en');
    });

    it('provides appropriate aria-label for explanatory note', () => {
      render(<WeatherDisplay weatherId={1} source="api" />);

      const noteElement = screen.getByRole('note');
      expect(noteElement).toHaveAttribute('aria-label', 'About how this weather data is used');
      expect(noteElement).toHaveTextContent(
        'This weather data is automatically embedded into the NFT from the coordinates.',
      );
    });
  });

  describe('Edge cases and error handling', () => {
    it('returns null for invalid weather ID', () => {
      const { container } = render(<WeatherDisplay weatherId={999 as never} source="api" />);
      expect(container.firstChild).toBeNull();
    });

    it('returns null for invalid source', () => {
      const { container } = render(<WeatherDisplay weatherId={1} source={'invalid' as never} />);
      expect(container.firstChild).toBeNull();
    });

    it('handles boundary weather IDs correctly', () => {
      const { rerender } = render(<WeatherDisplay weatherId={0} source="api" />);
      expect(screen.getByText('Clear (ID: 0)')).toBeInTheDocument();

      rerender(<WeatherDisplay weatherId={13} source="api" />);
      expect(screen.getByText('Rain (ID: 13)')).toBeInTheDocument();
    });
  });

  describe('Dark mode support', () => {
    it('has appropriate dark mode classes', () => {
      render(<WeatherDisplay weatherId={2} source="cache" />);

      const container = screen.getByRole('region');
      expect(container).toHaveClass(
        'bg-blue-50',
        'dark:bg-blue-900/20',
        'border-blue-200',
        'dark:border-blue-800',
      );
    });

    it('applies dark mode text colors correctly', () => {
      render(<WeatherDisplay weatherId={4} source="api" />);

      const title = screen.getByRole('heading');
      expect(title).toHaveClass('text-gray-700', 'dark:text-gray-300');

      const weatherName = screen.getByText('Showers (ID: 4)');
      expect(weatherName).toHaveClass('text-gray-900', 'dark:text-gray-100');

      const description = screen.getByText('Light showers');
      expect(description).toHaveClass('text-gray-600', 'dark:text-gray-400');
    });
  });

  describe('Weather type coverage', () => {
    const weatherTypes = [
      { id: 0, name: 'Clear', description: 'Clear sky' },
      { id: 1, name: 'Fair', description: 'Mostly clear' },
      { id: 2, name: 'Cloudy', description: 'Cloudy' },
      { id: 3, name: 'Fog', description: 'Foggy' },
      { id: 4, name: 'Showers', description: 'Light showers' },
      { id: 5, name: 'Light rain', description: 'Light rain' },
      { id: 6, name: 'Rain', description: 'Rain' },
      { id: 7, name: 'Heavy rain', description: 'Heavy rain' },
      { id: 8, name: 'Torrential rain', description: 'Extreme rain' },
      { id: 9, name: 'Light thunderstorm', description: 'Light thunderstorm' },
      { id: 10, name: 'Thunderstorm', description: 'Thunderstorm' },
      { id: 11, name: 'Snow', description: 'Snow' },
      { id: 12, name: 'Haze / Smoke', description: 'Haze/Smoke' },
      { id: 13, name: 'Rain', description: 'Rainy' },
    ];

    weatherTypes.forEach(({ id, name, description }) => {
      it(`renders weather type ${id} (${name}) correctly`, () => {
        render(<WeatherDisplay weatherId={id} source="api" />);

        expect(screen.getByText(`${name} (ID: ${id})`)).toBeInTheDocument();
        expect(screen.getByText(description)).toBeInTheDocument();
        expect(screen.getByRole('img', { name: `Weather icon: ${name}` })).toBeInTheDocument();
      });
    });
  });

  describe('Source type coverage', () => {
    const sources: Array<'api' | 'cache' | 'seasonal_default'> = [
      'api',
      'cache',
      'seasonal_default',
    ];

    sources.forEach((source) => {
      it(`renders ${source} source correctly`, () => {
        render(<WeatherDisplay weatherId={1} source={source} />);

        // Check that the appropriate source label is displayed
        const sourceLabels = {
          api: 'Real-time',
          cache: 'Cached',
          seasonal_default: 'Default',
        };

        expect(screen.getByText(sourceLabels[source])).toBeInTheDocument();
      });
    });
  });
});
