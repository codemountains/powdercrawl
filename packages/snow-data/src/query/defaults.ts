import type { SnowfallHours } from '../jma/snowfall-periods.ts';
import { dailyHistoryDefaultDays, dailyHistoryLimitDays } from './daily.ts';
import { historyLimitHours } from './hourly-time.ts';

export const defaultSnowfallHours: SnowfallHours = 24;

export const defaultResultLimit = 20;
export const maxResultLimit = 100;
export const resultLimitChoices = [10, defaultResultLimit, maxResultLimit];

export const defaultHistoryHours = 72;
export const historyHourChoices = [24, defaultHistoryHours, 168, historyLimitHours];
export const defaultStatisticsHours = 168;
export const dailyHistoryDayChoices = [dailyHistoryDefaultDays, 14, dailyHistoryLimitDays];

export const defaultNearbyRadiusKm = 50;
export const maxNearbyRadiusKm = 200;

export const minCompareStations = 2;
export const maxCompareStations = 10;

export const maxSnowfallTotalHours = 24;
/** Without from_jst, a snowfall total starts at the latest 21:00 JST before its end. */
export const overnightStartHourJst = 21;
/** The early-morning start that pages link and the MCP description suggests: dawn in JMA forecasts runs 03:00–06:00. */
export const earlyMorningStartHourJst = 3;
