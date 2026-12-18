import React, { createContext, useContext, useState, useEffect } from 'react';

export type Theme = 'light' | 'dark' | 'system';
export type Language = 'en' | 'es' | 'fr' | 'de';
export type Unit = 'USD' | 'XLM';
export type NotificationFrequency = 'realtime' | 'daily' | 'weekly' | 'never';

export interface Preferences {
  theme: Theme;
  language: Language;
  units: Unit;
  notificationFrequency: NotificationFrequency;
  dataPrivacy: {
    allowTracking: boolean;
    shareDataWithPartners: boolean;
  };
}

const defaultPreferences: Preferences = {
  theme: 'system',
  language: 'en',
  units: 'USD',
  notificationFrequency: 'daily',
  dataPrivacy: {
    allowTracking: true,
    shareDataWithPartners: false,
  },
};

interface PreferencesContextType {
  preferences: Preferences;
  updatePreference: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  exportPreferences: () => string;
  importPreferences: (data: string) => PreferencesImportResult;
}

export interface PreferencesImportResult {
  importedKeys: string[];
  errors: string[];
}

const PreferencesContext = createContext<PreferencesContextType | undefined>(undefined);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isOneOf = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === 'string' && values.some((candidate) => candidate === value);

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preferences, setPreferences] = useState<Preferences>(() => {
    try {
      const stored = localStorage.getItem('userPreferences');
      if (stored) {
        return { ...defaultPreferences, ...JSON.parse(stored) };
      }
    } catch (e) {
      console.error('Failed to load preferences', e);
    }
    return defaultPreferences;
  });

  useEffect(() => {
    localStorage.setItem('userPreferences', JSON.stringify(preferences));
  }, [preferences]);

  const updatePreference = <K extends keyof Preferences>(key: K, value: Preferences[K]) => {
    setPreferences((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const exportPreferences = () => {
    return JSON.stringify(preferences);
  };

  const importPreferences = (data: string): PreferencesImportResult => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Invalid JSON';
      return { importedKeys: [], errors: [`Invalid JSON: ${detail}`] };
    }

    if (!isRecord(parsed)) {
      return { importedKeys: [], errors: ['Preferences must be a JSON object.'] };
    }

    const updates: Partial<Omit<Preferences, 'dataPrivacy'>> = {};
    const privacyUpdates: Partial<Preferences['dataPrivacy']> = {};
    const errors: string[] = [];

    for (const [key, value] of Object.entries(parsed)) {
      switch (key) {
        case 'theme':
          if (isOneOf(value, ['light', 'dark', 'system'])) {
            updates.theme = value;
          } else {
            errors.push('theme must be "light", "dark", or "system".');
          }
          break;
        case 'language':
          if (isOneOf(value, ['en', 'es', 'fr', 'de'])) {
            updates.language = value;
          } else {
            errors.push('language must be "en", "es", "fr", or "de".');
          }
          break;
        case 'units':
          if (isOneOf(value, ['USD', 'XLM'])) {
            updates.units = value;
          } else {
            errors.push('units must be "USD" or "XLM".');
          }
          break;
        case 'notificationFrequency':
          if (isOneOf(value, ['realtime', 'daily', 'weekly', 'never'])) {
            updates.notificationFrequency = value;
          } else {
            errors.push(
              'notificationFrequency must be "realtime", "daily", "weekly", or "never".',
            );
          }
          break;
        case 'dataPrivacy':
          if (!isRecord(value)) {
            errors.push('dataPrivacy must be a JSON object.');
            break;
          }
          for (const [privacyKey, privacyValue] of Object.entries(value)) {
            if (privacyKey !== 'allowTracking' && privacyKey !== 'shareDataWithPartners') {
              errors.push(`Unknown preference key: dataPrivacy.${privacyKey}.`);
            } else if (typeof privacyValue !== 'boolean') {
              errors.push(`dataPrivacy.${privacyKey} must be a boolean.`);
            } else {
              privacyUpdates[privacyKey] = privacyValue;
            }
          }
          break;
        default:
          errors.push(`Unknown preference key: ${key}.`);
      }
    }

    const importedKeys = [
      ...Object.keys(updates),
      ...Object.keys(privacyUpdates).map((key) => `dataPrivacy.${key}`),
    ];

    if (importedKeys.length > 0) {
      setPreferences((current) => ({
        ...current,
        ...updates,
        dataPrivacy: { ...current.dataPrivacy, ...privacyUpdates },
      }));
    }

    if (importedKeys.length === 0 && errors.length === 0) {
      errors.push('No preferences were provided.');
    }

    return { importedKeys, errors };
  };

  return (
    <PreferencesContext.Provider value={{ preferences, updatePreference, exportPreferences, importPreferences }}>
      {children}
    </PreferencesContext.Provider>
  );
};

export const usePreferences = () => {
  const context = useContext(PreferencesContext);
  if (!context) {
    throw new Error('usePreferences must be used within a PreferencesProvider');
  }
  return context;
};
