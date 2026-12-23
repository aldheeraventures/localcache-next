import { APP_NAME, APP_VERSION, STATE_SCHEMA_VERSION } from '../shared/constants.js';
import { sanitizeStoredState } from './state-store.js';
import { FILTER_SOURCE_SCHEMA_VERSION, sanitizeFilterSourceState } from '../protection/filter-source-store.js';
import { createDefaultLearningState, sanitizeLearningState, sanitizeLegacyLearningStateV1 } from './learning-store.js';

export const BACKUP_FORMAT = 'localcache-next-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_MAX_BYTES = 8 * 1024 * 1024;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((item, index) => deepEqual(item, b[index]));
  }
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  return aKeys.length === bKeys.length
    && aKeys.every((key, index) => key === bKeys[index] && deepEqual(a[key], b[key]));
}

function jsonByteLength(value) {
  let serialized;
  try { serialized = JSON.stringify(value); }
  catch { throw new Error('The backup is not valid JSON data.'); }
  if (typeof serialized !== 'string') throw new Error('The backup is not valid JSON data.');
  return new TextEncoder().encode(serialized).byteLength;
}

export function createBackupEnvelope({ state, filterSources, learning = createDefaultLearningState() }, exportedAt = new Date().toISOString()) {
  if (!isRecord(state) || !isRecord(filterSources) || !isRecord(learning)) throw new Error('LocalCache data is not available for export.');
  const backup = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt,
    app: { name: APP_NAME, version: APP_VERSION },
    data: {
      state: structuredClone(state),
      filterSources: structuredClone(filterSources),
      learning: structuredClone(learning)
    }
  };
  if (jsonByteLength(backup) > BACKUP_MAX_BYTES) throw new Error('The LocalCache backup is too large to export.');
  return backup;
}


/**
 * Permission grants belong to a browser profile, not the exported JSON file.
 * Keep source rules/review state, but pause scheduled fetching on restore.
 */
export function prepareFilterSourcesForRestore(filterSources) {
  return {
    ...structuredClone(filterSources),
    sources: filterSources.sources.map((source) => source.autoUpdate
      ? {
          ...structuredClone(source),
          autoUpdate: false,
          nextUpdateAt: null,
          lastError: 'Automatic updates were paused during restore. Review permissions and re-enable them on this browser.'
        }
      : structuredClone(source))
  };
}

/** Validate the complete backup before any extension storage is changed. */
export function validateBackupEnvelope(input) {
  if (!isRecord(input)) throw new Error('This is not a LocalCache backup file.');
  if (jsonByteLength(input) > BACKUP_MAX_BYTES) throw new Error('The backup exceeds the 8 MB import limit.');
  if (input.format !== BACKUP_FORMAT) throw new Error('This file is not a LocalCache profile backup.');
  if (!Number.isInteger(input.formatVersion) || input.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported LocalCache backup format version: ${String(input.formatVersion)}.`);
  }
  if (!isRecord(input.app) || typeof input.app.name !== 'string' || typeof input.app.version !== 'string') {
    throw new Error('The backup is missing valid LocalCache version information.');
  }
  if (typeof input.exportedAt !== 'string' || !Number.isFinite(Date.parse(input.exportedAt))) {
    throw new Error('The backup export date is invalid.');
  }
  if (!isRecord(input.data) || !isRecord(input.data.state) || !isRecord(input.data.filterSources)) {
    throw new Error('The backup is missing LocalCache profile data.');
  }

  if (input.data.state.schemaVersion !== STATE_SCHEMA_VERSION) {
    throw new Error(`Settings schema ${String(input.data.state.schemaVersion)} is not supported by this build.`);
  }
  if (input.data.filterSources.schemaVersion !== FILTER_SOURCE_SCHEMA_VERSION) {
    throw new Error(`Filter-source schema ${String(input.data.filterSources.schemaVersion)} is not supported by this build.`);
  }

  const normalizedState = sanitizeStoredState(input.data.state);
  const normalizedSources = sanitizeFilterSourceState(input.data.filterSources);
  // v0.16 adds empty-by-default popup domain lists to the existing settings
  // schema. Preserve import compatibility for earlier v0.15 backups that do
  // not contain those newly optional arrays.
  const stateForComparison = structuredClone(input.data.state);
  stateForComparison.preferences ??= {};
  stateForComparison.preferences.popupBlockedDomains ??= [];
  stateForComparison.preferences.popupAllowedDomains ??= [];
  // v0.6.0 encrypted backups and v0.5.1 legacy JSON predate the learning store.
  const learningIsLegacyV1 = input.data.learning?.schemaVersion === 1;
  const normalizedLearning = input.data.learning === undefined
    ? createDefaultLearningState() : sanitizeLearningState(input.data.learning);
  const comparableLearning = learningIsLegacyV1
    ? sanitizeLegacyLearningStateV1(input.data.learning) : normalizedLearning;
  // v0.10 and earlier v2 learning payloads predate the optional autoEnroll
  // preference. Treat the absent field as its safe default (false) so old
  // encrypted backups remain importable without weakening other validation.
  const learningForComparison = isRecord(input.data.learning)
    && input.data.learning.schemaVersion === 2
    && !Object.hasOwn(input.data.learning, 'autoEnroll')
    ? { ...input.data.learning, autoEnroll: false }
    : input.data.learning;
  if (!deepEqual(normalizedState, stateForComparison)) {
    throw new Error('The backup contains invalid or unsupported settings. No data was imported.');
  }
  if (!deepEqual(normalizedSources, input.data.filterSources)) {
    throw new Error('The backup contains invalid or unsupported filter-source data. No data was imported.');
  }
  if (input.data.learning !== undefined && !deepEqual(comparableLearning, learningForComparison)) {
    throw new Error('The backup contains invalid or unsupported learning data. No data was imported.');
  }

  return {
    state: normalizedState,
    filterSources: normalizedSources,
    learning: normalizedLearning,
    exportedAt: input.exportedAt,
    appVersion: input.app.version
  };
}
