import type { BallisticSolution } from './ballistics';

/** Share the turret reference between the reticle readout and exported range card. */
export function elevationFromDial(solution: BallisticSolution, zeroRangeYd: number, currentDialRangeYd: number) {
  // A turret sitting at the zero range has nothing dialed. pointAt(zero) is not zero under today's
  // conditions (aerodynamic jump from a crosswind, Coriolis, a different atmosphere than the zero
  // was shot in), so subtracting it left the hold off from the total solution by exactly that much.
  const dialedElevationMil = Math.abs(currentDialRangeYd - zeroRangeYd) < 0.5 ? 0 : solution.pointAt(currentDialRangeYd).elevationMil;
  const remainingElevationMil = solution.target.elevationMil - dialedElevationMil;
  return { dialedElevationMil, remainingElevationMil };
}

export function rangeCardCsv(solution: BallisticSolution, dialedElevationMil: number) {
  const header = 'range_yd,total_elevation_mil,additional_from_current_dial_mil,windage_mil,wind_only_mil,spin_drift_mil,coriolis_horizontal_mil,coriolis_vertical_mil,velocity_fps,mach,energy_ft_lb,time_sec,path_in';
  const lines = solution.table.map((p) => [p.rangeYd, p.elevationMil.toFixed(2), (p.elevationMil - dialedElevationMil).toFixed(2), p.windageMil.toFixed(2), p.windMil.toFixed(2), p.spinDriftMil.toFixed(3), p.coriolisHorizontalMil.toFixed(3), p.coriolisVerticalMil.toFixed(3), p.velocityFps.toFixed(0), p.machNumber.toFixed(2), p.energyFtLb.toFixed(0), p.timeSec.toFixed(3), p.pathIn.toFixed(1)].join(','));
  return [header, ...lines].join('\n');
}
