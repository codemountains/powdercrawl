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
export const defaultNearbySnowLimit = 5;
export const placePageSize = 20;
export const nearbySnowPath = '/observations/nearby-snow';

export const minCompareStations = 2;
export const maxCompareStations = 10;
export const minComparePlaces = 2;
export const maxComparePlaces = 5;

export const maxSnowfallTotalHours = 24;
/** Without from_jst, a snowfall total starts at the latest 21:00 JST before its end. */
export const overnightStartHourJst = 21;
/** The early-morning start that pages link and the MCP description suggests: dawn in JMA forecasts runs 03:00–06:00. */
export const earlyMorningStartHourJst = 3;
/** Morning in JMA forecasts runs 06:00–09:00: a night ends by 09:00, and before 06:00 the night that began at 21:00 is still tonight. */
export const morningStartHourJst = 6;
export const morningEndHourJst = 9;
