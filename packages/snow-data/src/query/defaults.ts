import type { SnowfallHours } from '../jma/snowfall-periods.ts';
import { dailyHistoryDefaultDays, dailyHistoryLimitDays } from './daily.ts';
import { historyLimitHours } from './hourly-time.ts';

// Defaults, limits and offered choices shared by queries, web pages, MCP tools and their descriptions.
// Citation URLs omit a parameter that equals its default.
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
