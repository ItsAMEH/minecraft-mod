// src/lib/narrative/tension/config.ts
/** Stage 4 assumption: tension and event intensity are normalized inputs; time constants are in seconds (s), rates in inverse seconds (1/s). */

/** Configuration for continuous event hazard and tension hysteresis. */
export interface TensionConfig {
	/** Baseline hazard rate in inverse seconds (1/s); default 0.003. */
	lambdaBase: number;
	/** Initial hazard-growth rate in inverse seconds (1/s); default 0.002. */
	lambda0: number;
	/** Notoriety contribution coefficient, unitless; default 0.5. */
	alphaNotoriety: number;
	/** Level contribution coefficient, unitless; default 0.3. */
	alphaLevel: number;
	/** Minimum idle duration before an event can trigger, in seconds (s); default 180. */
	tMinSeconds: number;
	/** Base refractory duration per intensity point, in seconds (s); default 60. */
	refractoryBaseSeconds: number;
	/** Maximum hazard rate in inverse seconds (1/s); default 0.05. */
	lambdaMax: number;
	/** EWMA tension threshold for leaving low-tension state; default 0.65. */
	tensionEnter: number;
	/** EWMA tension threshold for re-entering low-tension state; default 0.35. */
	tensionExit: number;
	/** Minimum state dwell before switching, in seconds (s); default 30. */
	minDwellSeconds: number;
	/** EWMA update weight in [0, 1]; default 0.2. */
	ewmaAlpha: number;
}

/** Validated default values for tension tracking and event scheduling. */
export const DEFAULT_TENSION_CONFIG: TensionConfig = Object.freeze({
	lambdaBase: 0.003,
	lambda0: 0.002,
	alphaNotoriety: 0.5,
	alphaLevel: 0.3,
	tMinSeconds: 180,
	refractoryBaseSeconds: 60,
	lambdaMax: 0.05,
	tensionEnter: 0.65,
	tensionExit: 0.35,
	minDwellSeconds: 30,
	ewmaAlpha: 0.2,
});