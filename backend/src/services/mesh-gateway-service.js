"use strict";

/**
 * Gateway / RF telemetry is not stored anywhere yet (no gateway table, no OEM feed).
 * The previous fixtures were invented gateways, RSSI values and orphaned meters, and
 * they raised fake operator alerts. They are removed: until a real source is wired in
 * these stay empty and every response is flagged unavailable.
 */
const BASE_STATIONS = [];
const ORPHANED_METERS = [];

function calculateOverallSignalQuality(avgRssi) {
  if (avgRssi >= -75) return "Excellent";
  if (avgRssi >= -90) return "Fair";
  return "Weak";
}

/**
 * Returns comprehensive mesh gateway and RF network status
 */
function getMeshGatewayStatus(filter = {}) {
  const siteFilter = String(filter.siteId || filter.site || "").trim().toLowerCase();

  const gateways = siteFilter
    ? BASE_STATIONS.filter(
        (g) =>
          g.siteId.toLowerCase() === siteFilter ||
          g.siteCode.toLowerCase() === siteFilter ||
          g.siteName.toLowerCase().includes(siteFilter)
      )
    : BASE_STATIONS;

  const orphanedMeters = siteFilter
    ? ORPHANED_METERS.filter(
        (m) =>
          m.siteCode.toLowerCase() === siteFilter ||
          m.siteName.toLowerCase().includes(siteFilter)
      )
    : ORPHANED_METERS;

  // Network Totals
  const totalGateways = gateways.length;
  const onlineGateways = gateways.filter((g) => g.status === "online").length;
  const avgLatencyMs =
    totalGateways > 0
      ? Math.round(gateways.reduce((acc, g) => acc + g.pingLatencyMs, 0) / totalGateways)
      : 0;
  const avgPacketDeliveryRate =
    totalGateways > 0
      ? Math.round(
          (gateways.reduce((acc, g) => acc + g.packetDeliverySuccessRate, 0) / totalGateways) * 10
        ) / 10
      : 0;
  const avgRssiDbm =
    totalGateways > 0
      ? Math.round(gateways.reduce((acc, g) => acc + g.avgRssiDbm, 0) / totalGateways)
      : -75;
  const overallSignalQuality = calculateOverallSignalQuality(avgRssiDbm);

  // Hop aggregates
  const total0Hops = gateways.reduce((acc, g) => acc + g.hopDistribution.direct0Hops.count, 0);
  const total1Hop = gateways.reduce((acc, g) => acc + g.hopDistribution.repeater1Hop.count, 0);
  const total2PlusHops = gateways.reduce((acc, g) => acc + g.hopDistribution.multi2PlusHops.count, 0);
  const totalMeshNodes = total0Hops + total1Hop + total2PlusHops;

  const networkHopDistribution = {
    totalNodes: totalMeshNodes,
    direct0Hops: {
      count: total0Hops,
      percentage: totalMeshNodes > 0 ? Math.round((total0Hops / totalMeshNodes) * 1000) / 10 : 0
    },
    repeater1Hop: {
      count: total1Hop,
      percentage: totalMeshNodes > 0 ? Math.round((total1Hop / totalMeshNodes) * 1000) / 10 : 0
    },
    multi2PlusHops: {
      count: total2PlusHops,
      percentage: totalMeshNodes > 0 ? Math.round((total2PlusHops / totalMeshNodes) * 1000) / 10 : 0
    }
  };

  // Signal health breakdown (Excellent, Fair, Weak counts)
  const signalQualityBreakdown = {
    excellentCount: gateways.filter((g) => g.signalQuality === "Excellent").length,
    fairCount: gateways.filter((g) => g.signalQuality === "Fair").length,
    weakCount: gateways.filter((g) => g.signalQuality === "Weak").length
  };

  // Backhaul breakdown
  const backhaulBreakdown = {
    cellularCount: gateways.filter((g) => g.backhaulType === "Cellular").length,
    satelliteCount: gateways.filter((g) => g.backhaulType === "Satellite").length
  };

  return {
    summary: {
      totalGateways,
      onlineGateways,
      offlineGateways: totalGateways - onlineGateways,
      avgLatencyMs,
      avgPacketDeliveryRate,
      avgRssiDbm,
      overallSignalQuality,
      totalMeshNodes,
      totalOrphanedMeters: orphanedMeters.length,
      frequencyBand: "Sub-GHz 915 MHz ISM",
      modulation: "FSK / LoRa-compatible Mesh",
      refreshedAt: new Date().toISOString(),
      unavailable: totalGateways === 0,
      unavailableReason: totalGateways === 0 ? "No gateway telemetry source is connected for this OEM" : null
    },
    gateways,
    networkHopDistribution,
    signalQualityBreakdown,
    backhaulBreakdown,
    orphanedMeters
  };
}

/**
 * Returns structured SparkMeter NOVA operational & mesh health alerts
 * for the navbar notification system
 */
function getSparkMeterNovaAlerts() {
  const { gateways, orphanedMeters } = getMeshGatewayStatus();
  const alerts = [];
  const now = new Date();

  // 1. Degraded / Weak Signal Base Stations
  for (const bs of gateways) {
    if (bs.signalQuality === "Weak" || bs.packetDeliverySuccessRate < 96) {
      alerts.push({
        id: `nova-alert-${bs.gatewayId.toLowerCase()}`,
        gateway: bs.gatewayId,
        gatewayName: `${bs.gatewayName} (NOVA Base Station)`,
        station: bs.siteName,
        kind: "degraded",
        status: "false",
        successRate: bs.packetDeliverySuccessRate,
        rssiDbm: bs.avgRssiDbm,
        packetLossPercent: Number((100 - bs.packetDeliverySuccessRate).toFixed(1)),
        startedAt: new Date(Date.now() - 4 * 3600000).toISOString(),
        lastReportedAt: bs.lastHeartbeat,
        source: "sparkmeter-nova",
        system: "NOVA"
      });
    }
  }

  // 2. Critical Orphaned Mesh Meters (RF heartbeat missing > 1 hour)
  for (const orphan of orphanedMeters) {
    if (orphan.severity === "critical") {
      alerts.push({
        id: `nova-orphan-${orphan.meterSerial.toLowerCase()}`,
        gateway: orphan.meterSerial,
        gatewayName: `Mesh Node Outage: ${orphan.customerName} (${orphan.meterSerial})`,
        station: orphan.siteName,
        kind: "down",
        status: "false",
        successRate: 0,
        rssiDbm: orphan.lastRssiDbm,
        packetLossPercent: 100,
        startedAt: orphan.lastHeartbeatAt,
        lastReportedAt: orphan.lastHeartbeatAt,
        source: "sparkmeter-nova-mesh",
        system: "NOVA",
        failureReason: orphan.failureReason,
        recommendedAction: orphan.recommendedAction
      });
    }
  }

  return {
    alerts,
    eventIds: alerts.filter((a) => a.kind === "down" || a.kind === "degraded").map((a) => a.id),
    checkedAt: now.toISOString(),
    oem: "sparkmeter",
    systemName: "SparkMeter NOVA",
    unavailable: gateways.length === 0 && orphanedMeters.length === 0
  };
}

module.exports = {
  BASE_STATIONS,
  ORPHANED_METERS,
  getMeshGatewayStatus,
  getSparkMeterNovaAlerts
};

