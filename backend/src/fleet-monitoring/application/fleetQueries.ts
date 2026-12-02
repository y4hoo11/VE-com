// fleet-monitoring/application/fleetQueries.ts
// 読むだけのもの：車両の一覧・1台、車両の記録の一覧
import type { FleetVehicles, VehicleLogQuery, VehicleLogReader } from './ports';

export function makeFleetQueries(deps: { vehicles: FleetVehicles; logs: VehicleLogReader }) {
  return {
    listVehicles: () => deps.vehicles.list(),
    vehicleDetail: (id: string) => deps.vehicles.detail(id),
    findVehicle: (id: string) => deps.vehicles.findById(id),
    listLogs: (query: VehicleLogQuery) => deps.logs.list(query),
  };
}

export type FleetQueries = ReturnType<typeof makeFleetQueries>;
