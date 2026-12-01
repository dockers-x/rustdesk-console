import { useQuery } from "@tanstack/react-query";
import type { ThHTMLAttributes } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import {
  AddressBook,
  ChartBar,
  ClockCounterClockwise,
  Desktop,
  PlugsConnected,
  ArrowClockwise,
  ShareNetwork,
  ShieldCheck,
  SignIn,
  Users,
} from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { TableState } from "../components/TableState";
import { TableScrollRegion } from "../components/TableScrollRegion";
import { usePublicAdminConfig } from "../lib/adminTitle";
import { apiGet } from "../lib/api";
import { formatDateTime } from "../lib/dateFormat";

interface Overview {
  generated_at: string;
  version: string;
  start_time: string;
  uptime_seconds: number;
  totals: {
    users: number;
    admins: number;
    devices: number;
    online_devices: number;
    active_connections: number;
    address_books: number;
    share_records: number;
    login_logs: number;
    audit_connections: number;
    audit_files: number;
  };
  platforms: { name: string; count: number }[];
  recent_logins: {
    id: number;
    user_id: number;
    client: string;
    ip: string;
    type: string;
    platform: string;
    created_at?: string | null;
  }[];
  recent_connections: {
    id: number;
    action: string;
    conn_id: number;
    peer_id: string;
    from_peer: string;
    ip: string;
    created_at?: string | null;
  }[];
}

const columnHeaderProps: ThHTMLAttributes<HTMLTableCellElement> = { scope: "col" };

export function OverviewPage() {
  const { t } = useTranslation();
  const adminConfig = usePublicAdminConfig();
  const displayTimeZone = adminConfig.data?.timezone?.trim() || undefined;
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: () => apiGet<Overview>("/api/admin/overview"),
  });

  if (overview.isLoading) {
    return <TableState tone="loading">{t("loading")}</TableState>;
  }
  if (overview.error || !overview.data) {
    return (
      <TableState tone="error">
        {(overview.error as Error)?.message || t("operationFailed")}
      </TableState>
    );
  }

  const data = overview.data;
  const maxPlatform = Math.max(1, ...data.platforms.map((row) => row.count));

  return (
    <div className="mx-auto max-w-[1600px] space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("overview")}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md border border-kumo-line bg-kumo-base px-2 py-1 text-xs tabular-nums text-kumo-subtle">
            {t("consoleVersion")} {data.version}
          </span>
          <Button variant="secondary" disabled={overview.isFetching} onClick={() => void overview.refetch()}>
            <ArrowClockwise size={16} aria-hidden="true" />
            {t("refresh")}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard
          icon={<Users size={20} />}
          label={t("users")}
          value={data.totals.users}
          detail={t("adminCount", { count: data.totals.admins })}
        />
        <MetricCard
          icon={<Desktop size={20} />}
          label={t("devices")}
          value={data.totals.devices}
          detail={`${data.totals.online_devices} ${t("onlineDevices")}`}
        />
        <MetricCard
          icon={<PlugsConnected size={20} />}
          label={t("activeConnections")}
          value={data.totals.active_connections}
          detail={`${data.totals.audit_connections} ${t("auditConn")}`}
        />
        <MetricCard
          icon={<AddressBook size={20} />}
          label={t("addressBook")}
          value={data.totals.address_books}
          detail={`${data.totals.share_records} ${t("shareRecords")}`}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
        <section className="admin-surface min-w-0 rounded-xl border border-kumo-line p-4 sm:p-5">
          <div className="mb-4 flex items-center gap-3">
            <ChartBar className="mt-0.5 shrink-0 text-kumo-brand" size={20} />
            <div>
              <h2 className="font-semibold">{t("platformBreakdown")}</h2>
              <p className="mt-1 text-sm text-kumo-subtle">
                {t("platformBreakdownHint")}
              </p>
            </div>
          </div>
          <div className="space-y-3">
            {data.platforms.length === 0 && (
              <TableState tone="empty">{t("noData")}</TableState>
            )}
            {data.platforms.map((row) => (
              <div key={row.name} className="grid gap-1">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-medium">{row.name}</span>
                  <span className="font-mono tabular-nums text-kumo-subtle">
                    {row.count}
                  </span>
                </div>
                <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-kumo-tint">
                  <div
                    className="h-full rounded-full bg-kumo-brand"
                    style={{ width: `${(row.count / maxPlatform) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="admin-surface min-w-0 rounded-xl border border-kumo-line p-4 sm:p-5">
          <div className="mb-4 flex items-center gap-3">
            <ClockCounterClockwise
              className="mt-0.5 shrink-0 text-kumo-brand"
              size={20}
            />
            <h2 className="font-semibold">{t("recentActivity")}</h2>
          </div>
          <div className="grid gap-4 2xl:grid-cols-2">
            <RecentLoginTable rows={data.recent_logins} />
            <RecentConnectionTable rows={data.recent_connections} />
          </div>
        </section>
      </div>

      <div className="admin-surface grid overflow-hidden rounded-xl border border-kumo-line sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={<SignIn size={20} />}
          label={t("loginLogs")}
          value={data.totals.login_logs}
          detail={t("recentLoginEvents")}
          secondary
        />
        <MetricCard
          icon={<ShieldCheck size={20} />}
          label={t("auditFile")}
          value={data.totals.audit_files}
          detail={t("fileAuditEvents")}
          secondary
        />
        <MetricCard
          icon={<ShareNetwork size={20} />}
          label={t("shareRecords")}
          value={data.totals.share_records}
          detail={t("webClientShares")}
          secondary
        />
        <MetricCard
          icon={<ClockCounterClockwise size={20} />}
          label={t("uptime")}
          value={formatDuration(data.uptime_seconds)}
          detail={t("startedAt", {
            value: formatDateTime(data.start_time, displayTimeZone),
          })}
          secondary
        />
      </div>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  detail,
  secondary = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: number | string;
  detail: string;
  secondary?: boolean;
}) {
  const { i18n } = useTranslation();
  return (
    <section
      className={secondary
        ? "admin-secondary-metric min-w-0 px-4 py-4 sm:px-5"
        : "admin-surface min-w-0 rounded-xl border border-kumo-line p-3.5 sm:p-5"}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-kumo-subtle">{label}</p>
          <p
            className={`mt-2 break-words font-semibold tabular-nums ${
              secondary ? "text-xl" : "text-2xl tracking-tight sm:text-3xl"
            }`}
          >
            {typeof value === "number" ? value.toLocaleString(i18n.language) : value}
          </p>
        </div>
        <div className={`grid size-7 shrink-0 place-items-center rounded-lg sm:size-9 ${secondary ? "text-kumo-subtle" : "bg-kumo-tint text-kumo-brand"}`} aria-hidden="true">
          {icon}
        </div>
      </div>
      <p className={`break-words text-xs leading-5 text-kumo-subtle ${secondary ? "mt-1" : "mt-3 border-t border-kumo-line/60 pt-2.5"}`}>
        {detail}
      </p>
    </section>
  );
}

function RecentLoginTable({ rows }: { rows: Overview["recent_logins"] }) {
  const { t } = useTranslation();
  return (
    <TableScrollRegion label={t("loginLogs")} className="rounded-lg border border-kumo-line [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
      <Table>
        <caption className="px-3 py-2 text-left text-sm font-medium">{t("loginLogs")}</caption>
        <Table.Header>
          <Table.Row>
            <Table.Head {...columnHeaderProps}>{t("userId")}</Table.Head>
            <Table.Head {...columnHeaderProps}>{t("ip")}</Table.Head>
            <Table.Head {...columnHeaderProps}>{t("client")}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={row.id}>
              <Table.Cell>{row.user_id}</Table.Cell>
              <Table.Cell>{row.ip || "—"}</Table.Cell>
              <Table.Cell>{row.client || row.platform || "—"}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
      {rows.length === 0 && <TableState tone="empty">{t("noData")}</TableState>}
    </TableScrollRegion>
  );
}

function RecentConnectionTable({ rows }: { rows: Overview["recent_connections"] }) {
  const { t } = useTranslation();
  return (
    <TableScrollRegion label={t("auditConn")} className="rounded-lg border border-kumo-line [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
      <Table>
        <caption className="px-3 py-2 text-left text-sm font-medium">{t("auditConn")}</caption>
        <Table.Header>
          <Table.Row>
            <Table.Head {...columnHeaderProps}>{t("connId")}</Table.Head>
            <Table.Head {...columnHeaderProps}>{t("deviceId")}</Table.Head>
            <Table.Head {...columnHeaderProps}>{t("action")}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={row.id}>
              <Table.Cell>{row.conn_id || "—"}</Table.Cell>
              <Table.Cell>{row.peer_id || row.from_peer || "—"}</Table.Cell>
              <Table.Cell>{row.action || "—"}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
      {rows.length === 0 && <TableState tone="empty">{t("noData")}</TableState>}
    </TableScrollRegion>
  );
}

function formatDuration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
