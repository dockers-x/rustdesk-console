import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Switch } from "@cloudflare/kumo/components/switch";
import { Tabs } from "@cloudflare/kumo/components/tabs";
import { useKumoToastManager } from "@cloudflare/kumo/components/toast";
import { UserPasswordResetForm } from "../components/UserPasswordResetForm";
import { AvatarPreview } from "../components/AvatarPreview";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { InlineMessage } from "../components/InlineMessage";
import { OAUTH_PROVIDER_OPTIONS } from "../components/OAuthProviderBadge";
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  resourceFormDialogPanelClass,
} from "../components/DialogLayout";
import { TableState } from "../components/TableState";
import { TableScrollRegion } from "../components/TableScrollRegion";
import { TagPicker } from "../components/TagPicker";
import { usePublicAdminConfig } from "../lib/adminTitle";
import { apiGet, apiPost, http } from "../lib/api";
import { getAuthSessionId } from "../lib/auth";
import { copyToClipboard } from "../lib/clipboard";
import {
  formatDateTime,
  formatUnixSeconds,
} from "../lib/dateFormat";
import {
  parseStrategyOptionsValue,
  StrategyOptionsInput,
} from "./strategyOptions";
import type { FieldDef, ResourceConfig } from "./types";
import { CaretLeft, CaretRight, Plus } from "@phosphor-icons/react";
import { AuditExport, ResourceFilters } from "./AuditControls";

interface ListResult {
  list: Record<string, unknown>[];
  total: number;
  page: number;
  page_size: number;
}

const PAGE_SIZE = 10;
const RELATION_PAGE_SIZE = 200;

const TAG_COLORS = [
  { name: "red", hex: "#f44336", value: 0xfff44336 },
  { name: "green", hex: "#4caf50", value: 0xff4caf50 },
  { name: "blue", hex: "#2196f3", value: 0xff2196f3 },
  { name: "orange", hex: "#ff9800", value: 0xffff9800 },
  { name: "purple", hex: "#9c27b0", value: 0xff9c27b0 },
  { name: "grey", hex: "#9e9e9e", value: 0xff9e9e9e },
  { name: "cyan", hex: "#00bcd4", value: 0xff00bcd4 },
  { name: "lime", hex: "#cddc39", value: 0xffcddc39 },
  { name: "teal", hex: "#009688", value: 0xff009688 },
  { name: "pink", hex: "#f48fb1", value: 0xfff48fb1 },
  { name: "indigo", hex: "#3f51b5", value: 0xff3f51b5 },
  { name: "brown", hex: "#795548", value: 0xff795548 },
  { name: "yellow", hex: "#ffff00", value: 0xffffff00 },
] as const;

function initialForm(cfg: ResourceConfig, row?: Record<string, unknown>) {
  const f: Record<string, unknown> = {};
  for (const field of cfg.fields) {
    if (row) {
      f[field.name] = row[field.name] ?? field.defaultValue ?? "";
    } else {
      f[field.name] = field.defaultValue ?? (field.type === "switch" ? false : "");
    }
  }
  return f;
}

function tagColorFromName(name: string) {
  const lower = name.trim().toLowerCase();
  const named = TAG_COLORS.find((c) => c.name === lower);
  if (named) return named.value;
  const palette = TAG_COLORS.filter((c) => c.name !== "yellow");
  const sum = Array.from(name).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return palette[sum % palette.length]?.value ?? TAG_COLORS[0].value;
}

function argbToHex(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  return `#${((n >>> 0) & 0x00ffffff).toString(16).padStart(6, "0")}`;
}

function hexToArgb(hex: string) {
  const normalized = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return 0;
  return 0xff000000 + Number.parseInt(normalized, 16);
}

function normalizeFormPayload(cfg: ResourceConfig, source: Record<string, unknown>) {
  const payload = { ...source };
  for (const field of cfg.fields) {
    if (field.type === "color") {
      const current = Number(payload[field.name] ?? 0);
      if (!Number.isFinite(current) || current <= 0) {
        const seed = String(
          payload[field.colorSeedField ?? "name"] ?? "",
        ).trim();
        payload[field.name] = tagColorFromName(seed || "tag");
      }
    }
    if (field.type === "strategy_options") {
      payload[field.name] = parseStrategyOptionsValue(payload[field.name]);
    }
    if (field.type === "expiration") {
      payload[field.name] = expirationValueToTimestamp(payload[field.name]);
    }
    if (field.type === "tag_names") {
      payload[field.name] = stringArrayValue(payload[field.name]);
    }
    if (field.type === "scope_tags") {
      payload[field.name] = stringArrayValue(payload[field.name]).join(",");
    }
  }
  return payload;
}

function stringArrayValue(value: unknown) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter((item, index, items) => item && items.indexOf(item) === index);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter((item, index, items) => item && items.indexOf(item) === index);
  }
  return [];
}

export function ResourcePage({
  cfg,
  beforeTable,
  accessScope,
}: {
  cfg: ResourceConfig;
  beforeTable?: ReactNode;
  accessScope: string;
}) {
  const { t } = useTranslation();
  const toasts = useKumoToastManager();
  const qc = useQueryClient();
  const idField = cfg.idField ?? "id";
  const adminConfig = usePublicAdminConfig();
  const auditTimeZone = cfg.name === "audit_conn" ? adminConfig.data?.audit_timezone ?? "UTC" : undefined;
  const displayTimeZone = auditTimeZone ?? (adminConfig.data?.timezone?.trim() || undefined);

  const [searchParams] = useSearchParams();
  const linkedDeviceId = ["peers", "address_book"].includes(cfg.name)
    ? searchParams.get("id")
    : null;
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState((): Record<string, string> =>
    linkedDeviceId
      ? { id: linkedDeviceId }
      : cfg.name === "strategy_assignments"
        ? Object.fromEntries([...searchParams].filter(([key]) => key === "target_type" || key === "target_id"))
        : {},
  );
  const exactDeviceId = Boolean(linkedDeviceId && filters.id === linkedDeviceId);
  const activeFilters = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""));
  const [draft, setDraft] = useState(filters);
  // Keep typing local while text settles. Discrete choices and clearing apply immediately.
  useEffect(() => {
    if (draft === filters) return;
    const timer = window.setTimeout(() => {
      setFilters(draft);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, filters]);
  const setFilter = (name: string, value: string) => {
    const next = { ...draft };
    if (value) next[name] = value;
    else delete next[name];
    setDraft(next);
    const type = cfg.filters?.find((field) => field.name === name)?.type;
    if (!value || type === "select" || type === "date") {
      setFilters(next);
      setPage(1);
    }
  };
  const clearFilters = () => {
    const empty = {};
    setDraft(empty);
    setFilters(empty);
    setPage(1);
  };

  const sessionId = getAuthSessionId();
  const queryKey = useMemo(
    () => [cfg.name, page, filters, exactDeviceId, sessionId, accessScope],
    [cfg.name, page, filters, exactDeviceId, sessionId, accessScope],
  );
  const tracksPresence = cfg.name === "peers" || cfg.name === "my_peer";
  const { data, error, isLoading, refetch } = useQuery({
    queryKey,
    refetchInterval: tracksPresence ? 30_000 : cfg.name === "active_connection" ? 15_000 : undefined,
    // Unchanged heartbeats still need to age out on each successful poll.
    notifyOnChangeProps: tracksPresence ? ["data", "error", "isLoading", "dataUpdatedAt"] : undefined,
    queryFn: ({ signal }) =>
      apiGet<ListResult>(`${cfg.api}/list`, {
        page,
        page_size: PAGE_SIZE,
        exact_id: exactDeviceId || undefined,
        ...activeFilters,
      }, signal),
  });

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<unknown>(null);
  const [userEditTab, setUserEditTab] = useState<"details" | "password">("details");
  const [savedUserEmail, setSavedUserEmail] = useState("");
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [oneTimeSecret, setOneTimeSecret] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Record<string, unknown> | null>(
    null,
  );
  const editing = editingId !== null;
  const editingUser = editing && cfg.name === "users";
  const missingScopes = cfg.fields.some((field) =>
    field.type === "scope_tags" && stringArrayValue(form[field.name]).length === 0,
  );

  const openCreate = () => {
    save.reset();
    setEditingId(null);
    const defaults = initialForm(cfg);
    if (cfg.name === "strategy_assignments" && filters.target_type) {
      defaults.target_type = filters.target_type;
      defaults.target_id = filters.target_id ?? "";
    }
    setForm(defaults);
    setOpen(true);
  };
  const openEdit = (row: Record<string, unknown>) => {
    save.reset();
    setUserEditTab("details");
    setSavedUserEmail(typeof row.email === "string" ? row.email.trim() : "");
    setEditingId(row[idField]);
    setForm({ ...initialForm(cfg, row), [idField]: row[idField] });
    setOpen(true);
  };

  const save = useMutation({
    mutationFn: async () => {
      const url = editing ? `${cfg.api}/update` : `${cfg.api}/create`;
      const rawPayload = editing ? { ...form, [idField]: editingId } : form;
      const payload = normalizeFormPayload(cfg, rawPayload);
      return await apiPost<Record<string, unknown>>(url, payload);
    },
    onSuccess: (data) => {
      const token = data && typeof data.token === "string" ? data.token : "";
      setOneTimeSecret(token);
      setOpen(false);
      if (!token) toasts.add({ title: t("operationSuccess"), variant: "success" });
      void qc.invalidateQueries({ queryKey: [cfg.name] });
    },
  });

  const remove = useMutation({
    mutationFn: (id: unknown) =>
      apiPost(`${cfg.api}/delete`, { [idField]: id }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [cfg.name] }),
  });

  const rows = data?.list ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => {
    if (data && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages]);
  const showActions =
    cfg.rowActions || cfg.canEdit !== false || cfg.canDelete !== false;
  // The user actions are wider than several data columns combined.
  const actionColumnPin = cfg.name === "users" ? undefined : "right";

  return (
    <div>
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{t(cfg.titleKey)}</h1>
          {cfg.descriptionKey && <p className="mt-1 max-w-3xl text-sm leading-6 text-kumo-subtle">{t(cfg.descriptionKey)}</p>}
        </div>
        {cfg.canCreate !== false && (
          <Button variant="primary" icon={<Plus aria-hidden />} onClick={openCreate}>{t("create")}</Button>
        )}
      </header>

      {Boolean(cfg.filters?.length) && (
        <ResourceFilters definitions={cfg.filters ?? []} filters={draft} setFilter={setFilter}
          clearFilters={clearFilters} timeZone={auditTimeZone} />
      )}
      {cfg.csvFilename && (
        <AuditExport api={cfg.api} filename={cfg.csvFilename} params={draft} />
      )}

      {beforeTable}

      {oneTimeSecret && (
        <div className="mb-4">
          <InlineMessage tone="success">
            <span className="mr-2 font-medium">{t("oneTimeToken")}</span>
            <code className="break-all rounded border border-kumo-line bg-kumo-elevated px-1.5 py-0.5 font-mono text-xs">
              {oneTimeSecret}
            </code>
            <Button
              className="ml-2"
              size="sm"
              variant="secondary"
              onClick={() => void copyToClipboard(oneTimeSecret)}
            >
              {t("copy")}
            </Button>
          </InlineMessage>
        </div>
      )}

      <div className="admin-surface overflow-hidden rounded-xl border border-kumo-line">
        <TableScrollRegion label={t(cfg.titleKey)} className={tracksPresence ? "resource-table peer-table" : "resource-table"}>
          <Table className="min-w-max [&_th]:whitespace-nowrap [&_td]:align-middle">
            <Table.Header>
              <Table.Row>
                {cfg.columns.map((c) => (
                  <Table.Head key={c.key} className={c.hideOnMobile ? "hidden sm:table-cell" : undefined}>
                    {t(c.label)}
                  </Table.Head>
                ))}
                {showActions && (
                  <Table.Head sticky={actionColumnPin}>{t("actions")}</Table.Head>
                )}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map((row, i) => (
                <Table.Row key={String(row[idField] ?? i)}>
                  {cfg.columns.map((c) => (
                    <Table.Cell key={c.key} data-field={c.key} data-label={tracksPresence ? t(c.label) : undefined} className={c.hideOnMobile ? "hidden sm:table-cell" : undefined}>
                      {c.render
                        ? c.render(row, t)
                        : asText(row[c.key], c.key, displayTimeZone)}
                    </Table.Cell>
                  ))}
                  {showActions && (
                    <Table.Cell data-field="actions" sticky={actionColumnPin}>
                      <div className="flex flex-wrap items-center gap-1">
                        {cfg.rowActions?.(row, t, {
                          openDelete: (target) => {
                            remove.reset();
                            setDeleteTarget(target);
                          },
                        })}
                        {cfg.canEdit !== false && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openEdit(row)}
                          >
                            {t("edit")}
                          </Button>
                        )}
                        {cfg.canDelete !== false && (
                          <Button
                            size="sm"
                            variant="secondary-destructive"
                            className={cfg.csvFilename ? "min-h-11 sm:min-h-0" : undefined}
                            onClick={() => {
                              remove.reset();
                              setDeleteTarget(row);
                            }}
                          >
                            {t("delete")}
                          </Button>
                        )}
                      </div>
                    </Table.Cell>
                  )}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </TableScrollRegion>
        {isLoading && <TableState tone="loading">{t("loading")}</TableState>}
        {error && (
          <TableState tone="error">
            {(error as Error).message || t("operationFailed")}
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>{t("retryLoad")}</Button>
          </TableState>
        )}
        {data && !error && rows.length === 0 && (
          <TableState tone="empty">
            {Object.keys(activeFilters).length ? t("noMatchingRecords") : t("noData")}
          </TableState>
        )}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-kumo-line px-4 py-2.5 text-sm tabular-nums">
            <span role="status" className="text-kumo-subtle">{t("recordTotal", { count: total })}</span>
            <PageControls page={page} pages={totalPages} onPage={setPage} />
          </div>
        )}
      </div>

      {(cfg.canCreate !== false || cfg.canEdit !== false) && (
        <>
          <Dialog.Root open={open} onOpenChange={(next) => { if (!save.isPending) setOpen(next); }}>
            <Dialog size="lg" className={resourceFormDialogPanelClass}>
              <DialogHeader
                title={`${editing ? t("edit") : t("create")} · ${t(cfg.titleKey)}`}
                description={editing ? t("editDialogHint") : t("createDialogHint")}
              />
              {editingUser && (
                <div className="shrink-0 px-4 pt-3 sm:px-6">
                  <Tabs
                    value={userEditTab}
                    onValueChange={(value) => setUserEditTab(value === "password" ? "password" : "details")}
                    tabs={[
                      { value: "details", label: t("userEditDetails") },
                      { value: "password", label: t("resetPassword") },
                    ]}
                  />
                </div>
              )}
              {editingUser && userEditTab === "password" ? (
                open && <UserPasswordResetForm id={Number(editingId)} email={savedUserEmail} onClose={() => setOpen(false)} />
              ) : (
                <form className="flex min-h-0 flex-col" onSubmit={(event) => {
                  event.preventDefault();
                  if (!save.isPending && !missingScopes) save.mutate();
                }}>
                  <DialogBody>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {cfg.fields
                        .filter((f) => !(editing && f.createOnly))
                        .filter((f) => !f.visibleWhen || f.visibleWhen(form, editing))
                        .map((field) => {
                          const fullWidth =
                            field.type === "textarea" ||
                            field.type === "switch" ||
                            field.type === "color" ||
                            field.type === "avatar" ||
                            field.type === "strategy_options" ||
                            field.type === "tag_names" ||
                            field.type === "scope_tags" ||
                            field.type === "oauth_provider";
                          return (
                            <div
                              key={field.name}
                              className={fullWidth ? "sm:col-span-2" : undefined}
                            >
                              <FieldInput
                                field={field}
                                editing={editing}
                                value={form[field.name]}
                                form={form}
                                onChange={(v) =>
                                  setForm((s) => {
                                    const next = { ...s, [field.name]: v };
                                    for (const resetName of field.resetFieldsOnChange ?? []) {
                                      const resetField = cfg.fields.find(
                                        (candidate) => candidate.name === resetName,
                                      );
                                      next[resetName] =
                                        resetField?.defaultValue ??
                                        (resetField?.type === "switch" ? false : "");
                                    }
                                    return next;
                                  })
                                }
                              />
                            </div>
                          );
                        })}
                    </div>
                  </DialogBody>
                  <DialogFooter
                    error={
                      save.error
                        ? (save.error as Error).message || t("operationFailed")
                        : undefined
                    }
                  >
                    <Button variant="secondary" disabled={save.isPending} onClick={() => setOpen(false)}>
                      {t("cancel")}
                    </Button>
                    <Button variant="primary" type="submit" loading={save.isPending} disabled={save.isPending || missingScopes}>
                      {t("save")}
                    </Button>
                  </DialogFooter>
                </form>
              )}
            </Dialog>
          </Dialog.Root>
        </>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("confirmDeleteTitle")}
        description={t("confirmDeleteDescription")}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        error={
          remove.error
            ? (remove.error as Error).message || t("operationFailed")
            : undefined
        }
        loading={remove.isPending}
        onOpenChange={(next) => {
          if (!next) {
            setDeleteTarget(null);
            remove.reset();
          }
        }}
        onConfirm={() => {
          if (!deleteTarget) return;
          remove.mutate(deleteTarget[idField], {
            onSuccess: () => setDeleteTarget(null),
          });
        }}
      />
    </div>
  );
}

function asText(v: unknown, key = "", timeZone?: string): string {
  if (v === null || v === undefined) return "";
  if (isDateTimeKey(key)) {
    return formatDateTime(v, timeZone);
  }
  if (key === "expired_at") {
    return formatUnixSeconds(v, timeZone);
  }
  if (key === "expires_at" || key === "revoked_at") {
    const n = Number(v);
    if (Number.isFinite(n) && n <= 0) return "";
    return formatUnixSeconds(v, timeZone);
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function isDateTimeKey(key: string) {
  return key === "created_at" || key === "updated_at";
}

function FieldInput({
  field,
  editing,
  value,
  form,
  onChange,
}: {
  field: FieldDef;
  editing: boolean;
  value: unknown;
  form: Record<string, unknown>;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const locked = Boolean(editing && field.lockOnEdit);

  if (field.type === "switch") {
    const on = field.switchOn ?? true;
    const off = field.switchOff ?? false;
    const checked = value === on || value === true;
    return (
      <div className="rounded-lg border border-kumo-line bg-kumo-base px-3 py-2">
        <Switch
          label={t(field.label)}
          controlFirst={false}
          checked={checked}
          disabled={locked}
          onCheckedChange={(v: boolean) => onChange(v ? on : off)}
        />
        {field.hint && (
          <span className="mt-1 block text-xs text-kumo-subtle">
            {t(field.hint)}
          </span>
        )}
      </div>
    );
  }

  if (field.type === "select") {
    return (
      <label className="block">
        <span className="mb-1 block text-sm">{t(field.label)}</span>
        <select
          className="h-9 w-full rounded-lg border border-kumo-line bg-kumo-elevated px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
          value={String(value ?? "")}
          disabled={locked}
          onChange={(e) => {
            const raw = e.target.value;
            const opt = field.options?.find((o) => String(o.value) === raw);
            onChange(opt ? opt.value : raw);
          }}
        >
          {(field.options ?? []).map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {t(o.label)}
            </option>
          ))}
        </select>
        {field.hint && (
          <span className="mt-1 block text-xs text-kumo-subtle">
            {t(field.hint)}
          </span>
        )}
      </label>
    );
  }

  if (field.type === "oauth_provider") {
    return (
      <OAuthProviderInput
        field={field}
        value={value}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "expiration") {
    return (
      <ExpirationInput
        field={field}
        value={value}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "relation") {
    return (
      <RelationInput
        field={field}
        value={value}
        form={form}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "scope_tags") {
    return (
      <TagPicker
        label={t(field.label)}
        description={field.hint ? t(field.hint) : undefined}
        value={stringArrayValue(value)}
        options={(field.options ?? []).map((option) => String(option.value))}
        onChange={onChange}
        disabled={locked}
      />
    );
  }

  if (field.type === "tag_names") {
    return (
      <TagNamesInput
        field={field}
        value={value}
        form={form}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "color") {
    return (
      <TagColorInput
        field={field}
        value={value}
        form={form}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "avatar") {
    return (
      <AvatarInput
        field={field}
        value={value}
        locked={locked}
        onChange={onChange}
      />
    );
  }

  if (field.type === "strategy_options") {
    return (
      <StrategyOptionsInput
        label={t(field.label)}
        hint={field.hint ? t(field.hint) : undefined}
        value={value}
        onChange={onChange as (v: Record<string, string>) => void}
      />
    );
  }

  if (field.type === "textarea") {
    return (
      <label className="block">
        <span className="mb-1 block text-sm">{t(field.label)}</span>
        <textarea
          className="min-h-24 w-full rounded-lg border border-kumo-line bg-kumo-elevated px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
          value={value === null || value === undefined ? "" : String(value)}
          placeholder={field.placeholder ? t(field.placeholder) : undefined}
          disabled={locked}
          onChange={(e) => onChange(e.target.value)}
        />
        {field.hint && (
          <span className="mt-1 block text-xs text-kumo-subtle">
            {t(field.hint)}
          </span>
        )}
      </label>
    );
  }

  const inputType =
    field.type === "password"
      ? "password"
      : field.type === "number"
        ? "number"
        : "text";
  return (
    <label className="block">
      <span className="mb-1 block text-sm">{t(field.label)}</span>
      <Input
        aria-label={t(field.label)}
        className="w-full"
        type={inputType}
        value={value === null || value === undefined ? "" : String(value)}
        placeholder={field.placeholder ? t(field.placeholder) : undefined}
        disabled={locked}
        onChange={(e) =>
          onChange(
            field.type === "number"
              ? Number(e.target.value) || 0
              : e.target.value,
          )
        }
      />
      {field.hint && (
        <span className="mt-1 block text-xs text-kumo-subtle">
          {t(field.hint)}
        </span>
      )}
    </label>
  );
}

const EXPIRATION_UNITS = [
  { label: "expireUnitMinutes", value: "minutes", seconds: 60 },
  { label: "expireUnitHours", value: "hours", seconds: 3_600 },
  { label: "expireUnitDays", value: "days", seconds: 86_400 },
  { label: "expireUnitWeeks", value: "weeks", seconds: 604_800 },
] as const;

type ExpirationUnit = (typeof EXPIRATION_UNITS)[number]["value"];

function expirationValue(value: unknown) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const source = value as Record<string, unknown>;
    const amount = Number(source.amount ?? 0);
    const unit = String(source.unit ?? "days") as ExpirationUnit;
    return {
      amount: Number.isFinite(amount) && amount > 0 ? amount : 0,
      unit: EXPIRATION_UNITS.some((candidate) => candidate.value === unit)
        ? unit
        : "days",
    };
  }
  const seconds = Number(value ?? 0);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { amount: 0, unit: "days" as ExpirationUnit };
  }
  return { amount: seconds, unit: "days" as ExpirationUnit };
}

function expirationValueToTimestamp(value: unknown) {
  const parsed = expirationValue(value);
  if (parsed.amount <= 0) return 0;
  const unit = EXPIRATION_UNITS.find((candidate) => candidate.value === parsed.unit);
  if (!unit) return 0;
  return Math.floor(Date.now() / 1000) + Math.floor(parsed.amount * unit.seconds);
}

function ExpirationInput({
  field,
  value,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  locked: boolean;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const current = expirationValue(value);
  return (
    <label className="block">
      <span className="mb-1 block text-sm">{t(field.label)}</span>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(96px,auto)] gap-2">
        <Input
          aria-label={t(field.label)}
          className="w-full"
          type="number"
          min={0}
          step={1}
          value={String(current.amount)}
          disabled={locked}
          onChange={(e) =>
            onChange({
              ...current,
              amount: Number(e.target.value) || 0,
            })
          }
        />
        <select
          className="h-9 rounded-lg border border-kumo-line bg-kumo-elevated px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
          value={current.unit}
          disabled={locked || current.amount <= 0}
          onChange={(e) =>
            onChange({
              ...current,
              unit: e.target.value as ExpirationUnit,
            })
          }
        >
          {EXPIRATION_UNITS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </div>
      {field.hint && (
        <span className="mt-1 block text-xs text-kumo-subtle">
          {t(field.hint)}
        </span>
      )}
    </label>
  );
}

function TagNamesInput({
  field,
  value,
  form,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  form: Record<string, unknown>;
  locked: boolean;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const relation = field.relation;
  const api = typeof relation?.api === "function" ? relation.api(form) : relation?.api;
  const params =
    typeof relation?.params === "function"
      ? relation.params(form)
      : relation?.params ?? {};
  const historyRelation = field.tagHistory;
  const historyApi =
    typeof historyRelation?.api === "function"
      ? historyRelation.api(form)
      : historyRelation?.api;
  const historyParams =
    typeof historyRelation?.params === "function"
      ? historyRelation.params(form)
      : historyRelation?.params ?? {};
  const adminTagNeedsUser =
    api === "/api/admin/tag" && Number(form.user_id ?? 0) <= 0;
  const selected = stringArrayValue(value);
  const { data, isLoading, error } = useQuery({
    queryKey: ["tag-names", field.name, api, params],
    enabled: Boolean(api) && !adminTagNeedsUser,
    queryFn: () =>
      apiGet<ListResult>(`${api}/list`, {
        page: 1,
        page_size: RELATION_PAGE_SIZE,
        ...params,
      }),
  });
  const {
    data: historyData,
    isLoading: historyLoading,
    error: historyError,
  } = useQuery({
    queryKey: ["tag-name-history", field.name, historyApi, historyParams],
    enabled: Boolean(historyApi) && !adminTagNeedsUser,
    queryFn: () =>
      apiGet<ListResult>(`${historyApi}/list`, {
        page: 1,
        page_size: RELATION_PAGE_SIZE,
        ...historyParams,
      }),
  });
  const options = Array.from(new Set([
    ...(data?.list ?? []).map((row) => String(row.name ?? "").trim()),
    ...(historyData?.list ?? []).flatMap((row) => stringArrayValue(row.tags)),
  ])).filter(Boolean);
  const queryError = error ?? historyError;
  const pending = isLoading || historyLoading;
  const disabled = locked || pending || Boolean(queryError) || adminTagNeedsUser;
  const description = queryError
    ? queryError.message || t("operationFailed")
    : adminTagNeedsUser
      ? t("selectUserFirst")
      : pending
        ? t("loading")
        : t(field.hint ?? "tagInputHint");
  return (
    <TagPicker label={t(field.label)} value={selected} options={options}
      description={description} onChange={onChange} disabled={disabled} allowCustom />
  );
}

function PageControls({ page, pages, onPage, pending = false }: {
  page: number;
  pages: number;
  onPage: (page: number) => void;
  pending?: boolean;
}) {
  const { t } = useTranslation();
  if (pages <= 1 && page <= 1) return null;
  return (
    <div className="flex items-center gap-2 tabular-nums">
      <Button type="button" size="sm" variant="secondary" aria-label={t("consolePreviousPage")} title={t("consolePreviousPage")}
        disabled={pending || page <= 1} onClick={() => onPage(page - 1)}>
        <CaretLeft size={16} aria-hidden />
      </Button>
      <span aria-live="polite">{page} / {pages || "—"}</span>
      <Button type="button" size="sm" variant="secondary" aria-label={t("consoleNextPage")} title={t("consoleNextPage")}
        disabled={pending || page >= pages} onClick={() => onPage(page + 1)}>
        <CaretRight size={16} aria-hidden />
      </Button>
    </div>
  );
}

interface RelationProps {
  field: FieldDef;
  value: unknown;
  locked: boolean;
  onChange: (v: unknown) => void;
}

function RelationInput({ form, ...props }: RelationProps & { form: Record<string, unknown> }) {
  const relation = props.field.relation;
  if (!relation) return null;
  const api = typeof relation.api === "function" ? relation.api(form) : relation.api;
  const params = typeof relation.params === "function" ? relation.params(form) : relation.params ?? {};
  // Switching target type or parent collection starts a fresh search.
  return <RelationPicker key={JSON.stringify([api, params])} {...props} api={api} params={params} />;
}

function RelationPicker({ field, value, locked, onChange, api, params }: RelationProps & {
  api: string;
  params: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const relation = field.relation;
  const valueField = relation?.valueField ?? "id";
  const labelFields = relation?.labelFields ?? ["name", "username", "hostname", "id"];
  const users = api === "/api/admin/user";
  const selectedValue = value == null || Number(value) === 0 ? "" : String(value);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [username, setUsername] = useState("");
  const searching = search.trim() !== username;
  useEffect(() => {
    if (!searching) return;
    const timer = setTimeout(() => {
      setPage(1);
      setUsername(search.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [search, searching]);

  const query = users
    ? { page, page_size: 50, username, user_id: selectedValue || undefined }
    : { page, page_size: RELATION_PAGE_SIZE, ...params };
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["relation", getAuthSessionId(), api, query],
    enabled: Boolean(api) && !searching,
    queryFn: ({ signal }) => apiGet<ListResult & { selected?: Record<string, unknown> }>(
      `${api}/${users ? "options" : "list"}`, query, signal,
    ),
  });
  const rows = data?.list ?? [];
  const pages = data?.page_size ? Math.ceil(data.total / data.page_size) : 0;
  const offPage = selectedValue && !rows.some(row => String(row[valueField]) === selectedValue);
  const pending = isLoading || searching;

  return (
    <div className="min-w-0">
      <label className="block">
        <span className="mb-1 block text-sm">{t(field.label)}</span>
        <select
          className="h-9 w-full rounded-lg border border-kumo-line bg-kumo-elevated px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
          value={selectedValue}
          disabled={locked || pending || Boolean(error)}
          onChange={(e) => {
            const raw = e.target.value;
            onChange(relation?.valueAsString ? raw : raw === "" ? 0 : Number(raw) || raw);
          }}
        >
          {(relation?.includeEmptyOption !== false || !selectedValue) && (
            <option value="">{t(relation?.emptyLabel ?? "selectResource")}</option>
          )}
          {offPage && (
            <option value={selectedValue}>
              {data?.selected ? relationLabel(data.selected, labelFields) : `#${selectedValue}`}
            </option>
          )}
          {rows.map((row) => (
            <option key={String(row[valueField])} value={String(row[valueField])}>
              {relationLabel(row, labelFields)}
            </option>
          ))}
        </select>
      </label>
      {users && !locked && (
        <input
          type="search" aria-label={t("searchUsername")} placeholder={t("searchUsername")}
          className="mt-2 h-9 w-full rounded-lg border border-kumo-line bg-kumo-elevated px-3 text-sm"
          value={search} onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
        />
      )}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-xs text-kumo-subtle">
        <span role="status">
          {error ? error.message || t("operationFailed")
            : pending ? t("loading")
            : username ? rows.length ? t("recordTotal", { count: data?.total }) : t("noMatchingRecords")
            : t(field.hint ?? "selectResourceHint")}
        </span>
        {error && <Button type="button" size="sm" variant="secondary" onClick={() => void refetch()}>{t("retryLoad")}</Button>}
        {!locked && <PageControls page={page} pages={pages} pending={pending} onPage={setPage} />}
      </div>
    </div>
  );
}

function OAuthProviderInput({
  field,
  value,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  locked: boolean;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const selected = String(value ?? "");

  return (
    <div className="rounded-lg border border-kumo-line bg-kumo-base p-3">
      <span className="mb-2 block text-sm">{t(field.label)}</span>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {OAUTH_PROVIDER_OPTIONS.map((provider) => {
          const Icon = provider.icon;
          return (
            <button
              key={provider.value}
              type="button"
              disabled={locked}
              className={[
                "flex min-h-[44px] min-w-0 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand disabled:opacity-50",
                selected === provider.value
                  ? "border-kumo-brand bg-kumo-tint text-kumo-default"
                  : "border-kumo-line bg-kumo-elevated text-kumo-subtle hover:text-kumo-default",
              ].join(" ")}
              onClick={() => onChange(provider.value)}
            >
              {provider.image ? (
                <img
                  src={provider.image}
                  alt=""
                  className="size-4 shrink-0 rounded-full"
                  aria-hidden="true"
                />
              ) : Icon ? (
                <Icon
                  size={15}
                  weight="regular"
                  className="shrink-0"
                  aria-hidden
                />
              ) : null}
              <span className="whitespace-nowrap">{provider.label}</span>
            </button>
          );
        })}
      </div>
      {field.hint && (
        <span className="mt-2 block text-xs text-kumo-subtle">
          {t(field.hint)}
        </span>
      )}
    </div>
  );
}

function relationLabel(row: Record<string, unknown>, fields: string[]) {
  const main =
    fields
      .filter((f) => f !== "id")
      .map((f) => row[f])
      .find((v) => v !== null && v !== undefined && String(v).trim() !== "") ??
    row.id;
  const id = row.id;
  if (id !== null && id !== undefined && String(id) !== String(main)) {
    return `${String(main)} (#${String(id)})`;
  }
  return String(main ?? "");
}

function TagColorInput({
  field,
  value,
  form,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  form: Record<string, unknown>;
  locked: boolean;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const seed = String(form[field.colorSeedField ?? "name"] ?? "");
  const colorValue = Number(value) > 0 ? Number(value) : tagColorFromName(seed || "tag");
  const hex = argbToHex(colorValue) || "#f44336";

  return (
    <div className="rounded-lg border border-kumo-line bg-kumo-base p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{t(field.label)}</span>
        <label className="inline-flex items-center gap-2 text-xs text-kumo-subtle">
          <span>{hex}</span>
          <input
            aria-label={t(field.label)}
            type="color"
            className="size-8 rounded border border-kumo-line bg-transparent p-0"
            value={hex}
            disabled={locked}
            onChange={(e) => onChange(hexToArgb(e.target.value))}
          />
        </label>
      </div>
      <div className="grid grid-cols-7 gap-2 sm:grid-cols-[repeat(13,minmax(0,1fr))]">
        {TAG_COLORS.map((c) => (
          <button
            key={c.name}
            type="button"
            className="flex size-8 items-center justify-center rounded-md border border-kumo-line focus:outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand disabled:opacity-50"
            style={{ backgroundColor: c.hex }}
            aria-label={`${t(field.label)} ${c.name}`}
            disabled={locked}
            onClick={() => onChange(c.value)}
          >
            {c.value === colorValue && (
              <span className="size-3 rounded-full bg-kumo-elevated shadow-sm" />
            )}
          </button>
        ))}
      </div>
      {field.hint && (
        <span className="mt-2 block text-xs text-kumo-subtle">
          {t(field.hint)}
        </span>
      )}
    </div>
  );
}

function AvatarInput({
  field,
  value,
  locked,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  locked: boolean;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const avatar = value === null || value === undefined ? "" : String(value);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      return (await http.post("/api/admin/file/upload", formData)) as unknown as {
        url?: string;
      };
    },
    onSuccess: (data) => {
      if (data.url) onChange(data.url);
    },
  });

  return (
    <div className="rounded-lg border border-kumo-line bg-kumo-base p-3">
      <span className="mb-2 block text-sm">{t(field.label)}</span>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <AvatarPreview
          src={avatar}
          alt={t("avatarPreview")}
          fallback={t("avatar")}
          className="size-16 bg-kumo-elevated"
        />
        <div className="min-w-0 flex-1">
          <Input
            aria-label={t(field.label)}
            className="w-full"
            value={avatar}
            placeholder={field.placeholder ? t(field.placeholder) : undefined}
            disabled={locked}
            onChange={(e) => onChange(e.target.value)}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-kumo-line bg-kumo-elevated px-3 text-sm transition-colors hover:bg-kumo-tint">
              {upload.isPending ? t("uploading") : t("uploadAvatar")}
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                disabled={locked || upload.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload.mutate(file);
                  e.currentTarget.value = "";
                }}
              />
            </label>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || !avatar}
              onClick={() => onChange("")}
            >
              {t("clear")}
            </Button>
          </div>
          <span className="mt-1 block text-xs text-kumo-subtle">
            {upload.error
              ? (upload.error as Error).message || t("operationFailed")
              : field.hint
                ? t(field.hint)
                : t("avatarHint")}
          </span>
        </div>
      </div>
    </div>
  );
}
