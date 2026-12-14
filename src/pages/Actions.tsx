import { DecisionSnapshot } from "@/components/DecisionSnapshot";
import { DemoDataNotice } from "@/components/DemoDataNotice";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { isApprover } from "@/lib/authority";
import { X } from "lucide-react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { DEMO_MODE } from "@/lib/constants";
import { initDemo } from "@/lib/initDemo";
import { formatCurrency } from "@/lib/format";
import { toast } from "sonner";
import { format } from "date-fns";
import { Loader2, CheckCircle2, XCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { AgentPill } from "@/components/AgentPill";
import { NewCustomerActionCard } from "@/components/NewCustomerActionCard";
import { WeekChange, useWeekChanges } from "@/components/WeekChange";
import { PolicyVersionNote } from "@/components/PolicyVersionNote";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

export default function Actions() {
  const queryClient = useQueryClient();
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approveNote, setApproveNote] = useState("");
  // Production: an approver may set another amount (with a note). The demo always uses the proposal.
  const [approveAmount, setApproveAmount] = useState("");
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [resetting, setResetting] = useState(false);
  const [params, setParams] = useSearchParams();
  const filterCustomerId = params.get("customer_id");
  const { appUser } = useAuth();
  // A signed-in person decides by their role, in the demo too (its personas show the roles:
  // a sales rep looks around). A visitor not signed in may try it in the demo only.
  const canDecide = appUser ? isApprover(appUser.role) : DEMO_MODE;

  // ── Pending Actions ─────────────────────────────────────────────────────────
  const { data: pendingActions, isLoading: pendingLoading, refetch: refetchPending } = useQuery({
    queryKey: ["actions-pending", filterCustomerId],
    queryFn: async () => {
      let query = supabase
        .from("pending_actions")
        .select("*, customers(company_name, credit_limit)")
        .eq("status", "pending")
        .eq("is_demo", DEMO_MODE);
      // Onboarding is off in the demo, so its new-customer proposals are not shown there.
      if (DEMO_MODE) query = query.neq("action_type", "NEW_CREDIT_LIMIT");
      if (filterCustomerId) query = query.eq("customer_id", filterCustomerId);
      const { data } = await query.order("created_at", { ascending: false });
      return data ?? [];
    },
    refetchInterval: 30000,
  });

  const { data: weekChanges } = useWeekChanges((pendingActions ?? []).filter((a: any) => a.action_type !== "NEW_CREDIT_LIMIT").map((a: any) => a.customer_id));

  // ── Completed Actions ────────────────────────────────────────────────────────
  const { data: completedActions } = useQuery({
    queryKey: ["actions-completed"],
    queryFn: async () => {
      const { data } = await supabase
        .from("pending_actions")
        .select("*, customers(company_name)")
        .eq("is_demo", DEMO_MODE)
        .in("status", ["approved", "rejected"])
        .order("reviewed_at", { ascending: false });
      return data ?? [];
    },
    refetchInterval: 30000,
  });

  // ── Approve ─────────────────────────────────────────────────────────────────
  // Writes go through the demo-actions edge function (service role) rather than
  // directly via the anon key — pending_actions/customers/credit_actions are
  // anon-read-only. See 20260920000000_tighten_anon_write_rls.sql.
  const approveMutation = useMutation({
    mutationFn: async ({ action, note, amount }: { action: any; note: string; amount?: number }) => {
      const { data, error } = await supabase.functions.invoke("demo-actions", {
        body: {
          action: "approve",
          pending_action_id: action.id,
          action_type: action.action_type,
          customer_id: action.customer_id,
          proposed_value: action.proposed_value,
          current_value: action.current_value,
          agent_name: action.agent_name,
          rationale: action.rationale,
          note,
          ...(amount !== undefined ? { approved_value: amount } : {}),
        },
      });
      if (error) {
        const ctx = (error as { context?: Response }).context;
        const j = ctx && typeof ctx.json === "function" ? await ctx.json().catch(() => null) : null;
        throw new Error(j?.error ?? error.message);
      }
      return data as { decision?: string; message?: string };
    },
    onError: (e) => toast.error((e as Error).message),
    onSuccess: (data) => {
      refetchPending();
      queryClient.invalidateQueries({ queryKey: ["pending-actions-count"] });
      queryClient.invalidateQueries({ queryKey: ["actions-completed"] });
      queryClient.invalidateQueries({ queryKey: ["activity-feed"] });
      setApprovingId(null);
      setApproveNote("");
      setApproveAmount("");
      toast.success(data?.decision === "recommended" ? (data.message ?? "Recommended; it waits for someone whose authority covers it.") : "Action approved");
    },
  });

  // ── Reject ──────────────────────────────────────────────────────────────────
  const rejectMutation = useMutation({
    mutationFn: async ({ id, note }: { id: string; note: string }) => {
      const { error } = await supabase.functions.invoke("demo-actions", {
        body: { action: "reject", pending_action_id: id, note },
      });
      if (error) throw error;
    },
    onSuccess: () => {
      refetchPending();
      queryClient.invalidateQueries({ queryKey: ["pending-actions-count"] });
      queryClient.invalidateQueries({ queryKey: ["actions-completed"] });
      setRejectingId(null);
      setRejectNote("");
      toast.success("Action rejected");
    },
  });

  // ── Reset Demo ──────────────────────────────────────────────────────────────
  const resetDemo = async () => {
    setResetting(true);
    try {
      await initDemo();
      queryClient.invalidateQueries();
      toast.success("Demo reset successfully");
    } catch (e) {
      toast.error(e instanceof Error && /reset it again/.test(e.message) ? e.message : "Failed to reset demo");
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6 pb-48">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Actions</h1>
          <p className="text-xs text-muted-foreground mt-1">
            AI-recommended actions awaiting your approval.
          </p>
        </div>
        {DEMO_MODE && (
          <AlertDialog>
            <div>
              <AlertDialogTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-muted-foreground"
                  disabled={resetting}
                >
                  {resetting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}
                  {resetting ? "Resetting…" : "Reset Demo"}
                </Button>
              </AlertDialogTrigger>
              {resetting && (
                <p className="text-xs text-muted-foreground mt-1">Takes about 10 seconds</p>
              )}
            </div>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Reset the demo?</AlertDialogTitle>
                <AlertDialogDescription>
                  This replays the demo for everyone: it clears approvals and rejections, restores the credit limits and reruns every agent on the sample data with today's dates.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={resetDemo}
                  disabled={resetting}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  {resetting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                  Reset
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      {filterCustomerId && (
        <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-xs w-fit">
          Customer: {(pendingActions as { customers?: { company_name?: string } }[] | undefined)?.[0]?.customers?.company_name ?? "one customer"}
          <button type="button" aria-label="Show all actions" onClick={() => setParams(new URLSearchParams(), { replace: true })}><X className="h-3 w-3" /></button>
        </span>
      )}
      <DemoDataNotice message="Proposed actions here come from the demo's fictional data. Approving one changes the shared demo for every visitor until the next daily refresh or Reset Demo." />

      {/* Pending Actions */}
      <div>
        <div className="flex items-center gap-2 mb-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Actions Awaiting Approval
          </h2>
          {(pendingActions?.length ?? 0) > 0 && (
            <span className="bg-severity-critical text-primary-foreground text-[10px] font-semibold px-1.5 py-0.5 rounded-full min-w-[18px] text-center">
              {pendingActions!.length}
            </span>
          )}
        </div>

        {pendingLoading ? (
          <div className="flex items-center justify-center h-24 border border-dashed rounded-xl text-muted-foreground text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading actions…
          </div>
        ) : !pendingActions || pendingActions.length === 0 ? (
          <div className="flex items-center justify-center h-24 border border-dashed rounded-xl text-muted-foreground text-sm">
            No pending actions.
          </div>
        ) : (
          <div className="space-y-3">
            {(pendingActions as any[]).map((action) => {
              if (action.action_type === "NEW_CREDIT_LIMIT") {
                return <NewCustomerActionCard key={action.id} action={action} />;
              }
              const cust = action.customers;
              const isApprovingThis = approvingId === action.id;
              const isRejectingThis = rejectingId === action.id;
              return (
                <div key={action.id} className="bg-card rounded-xl border p-4 space-y-3 text-xs">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-agent-aging/15 text-agent-aging border-0 text-[10px]">
                      ⚠ PENDING APPROVAL
                    </Badge>
                    <AgentPill agentName={action.agent_name} />
                  </div>
                  <p className="text-sm font-semibold text-foreground">
                    {cust?.company_name}
                  </p>
                  <p className="text-foreground">
                    Action:{" "}
                    <span className="font-medium capitalize">
                      {action.action_type?.replace(/_/g, " ").toLowerCase()}
                    </span>
                  </p>
                  {action.action_type === "CREDIT_LIMIT_REDUCTION" && (
                    <p className="font-mono text-foreground">
                      {formatCurrency(action.current_value)} → {formatCurrency(action.proposed_value)}
                    </p>
                  )}
                  {action.rationale && (
                    <p className="text-muted-foreground italic">"{action.rationale}"</p>
                  )}
                  <WeekChange row={weekChanges?.get(action.customer_id)} companyName={cust?.company_name} />
                  {action.recommended_by_user && action.escalated_value != null && (
                    <p className="rounded-md bg-amber-500/10 px-3 py-2 text-foreground">
                      <span className="font-medium">Recommended at {formatCurrency(action.escalated_value)}</span> by {action.recommended_by ?? "a colleague"}: above their approval authority, so it needs someone whose authority covers it.
                      {action.recommended_note ? <> Note: “{action.recommended_note}”</> : null}
                    </p>
                  )}
                  <p className="text-muted-foreground text-[10px]">
                    Created {format(new Date(action.created_at), "MMM d, HH:mm")}
                  </p>
                  <PolicyVersionNote version={action.policy_version} />

                  {isApprovingThis ? (
                    <div className="space-y-2">
                      {!DEMO_MODE && action.action_type === "CREDIT_LIMIT_REDUCTION" && (
                        <label className="block space-y-1">
                          <span className="text-[10px] text-muted-foreground">New limit (USD); change it to approve a different amount</span>
                          <Input value={approveAmount} inputMode="numeric" placeholder={String(action.escalated_value ?? action.proposed_value ?? "")}
                            onChange={(e) => setApproveAmount(e.target.value.replace(/[^0-9]/g, ""))} className="text-xs h-8 font-mono max-w-[200px]" />
                        </label>
                      )}
                      <Input
                        placeholder={approveAmount && Number(approveAmount) !== Number(action.proposed_value) ? "Why a different amount (required)" : "Add a note (optional)"}
                        value={approveNote}
                        onChange={(e) => setApproveNote(e.target.value)}
                        className="text-xs h-8"
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="h-7 text-xs bg-risk-current hover:bg-risk-current/90 text-primary-foreground"
                          onClick={() => approveMutation.mutate({ action, note: approveNote, amount: !DEMO_MODE ? (approveAmount ? Number(approveAmount) : action.escalated_value ?? undefined) : undefined })}
                          disabled={approveMutation.isPending}
                        >
                          {approveMutation.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                          Confirm Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => { setApprovingId(null); setApproveNote(""); setApproveAmount(""); }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : isRejectingThis ? (
                    <div className="space-y-2">
                      <Input
                        placeholder="Add a note (optional)"
                        value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                        className="text-xs h-8"
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          className="h-7 text-xs"
                          onClick={() => rejectMutation.mutate({ id: action.id, note: rejectNote })}
                          disabled={rejectMutation.isPending}
                        >
                          {rejectMutation.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                          Confirm Reject
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => { setRejectingId(null); setRejectNote(""); }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : !canDecide ? (
                    <p className="text-xs text-muted-foreground">
                      {appUser
                        ? "Sales and viewers don't approve or reject: a credit analyst or manager decides."
                        : <>To approve or reject, <Link to="/login" className="text-primary hover:underline">sign in{DEMO_MODE ? " (try it as credit manager)" : ""}</Link>.</>}
                    </p>
                  ) : (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="h-7 text-xs bg-risk-current hover:bg-risk-current/90 text-primary-foreground"
                        onClick={() => { setApprovingId(action.id); setRejectingId(null); setRejectNote(""); }}
                      >
                        <CheckCircle2 className="h-3 w-3 mr-1" /> Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs text-severity-critical border-severity-critical/30"
                        onClick={() => { setRejectingId(action.id); setApprovingId(null); setApproveNote(""); }}
                      >
                        <XCircle className="h-3 w-3 mr-1" /> Reject
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Completed Actions */}
      {(completedActions?.length ?? 0) > 0 && (
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
            Completed
          </h2>
          <div className="bg-card rounded-xl border overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50">
                <tr className="text-xs text-muted-foreground">
                  <th className="text-left p-3 font-medium">Customer</th>
                  <th className="text-left p-3 font-medium">Action</th>
                  <th className="text-left p-3 font-medium">Status</th>
                  <th className="text-left p-3 font-medium">Note</th>
                  <th className="text-left p-3 font-medium">Decided by</th>
                  <th className="text-left p-3 font-medium">Figures</th>
                  <th className="text-left p-3 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(completedActions as any[]).map((action) => {
                  const cust = action.customers;
                  return (
                    <tr key={action.id} className="hover:bg-secondary/30 transition-colors">
                      <td className="p-3">
                        <span className="font-medium text-xs">{cust?.company_name ?? "—"}</span>
                      </td>
                      <td className="p-3 text-xs text-muted-foreground">
                        <span className="capitalize">{action.action_type?.replace(/_/g, " ").toLowerCase()}</span>
                        {action.status === "approved" && action.decided_value != null && action.current_value != null && (
                          <div className="tabular-nums">
                            ${Math.round(Number(action.current_value)).toLocaleString("en-US")} → ${Math.round(Number(action.decided_value)).toLocaleString("en-US")}
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        {action.status === "approved" ? (
                          <Badge variant="outline" className="bg-emerald-500/10 text-emerald-600 border-emerald-400/30 text-[10px] h-5">
                            Approved
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/30 text-[10px] h-5">
                            Rejected
                          </Badge>
                        )}
                      </td>
                      <td className="p-3 text-xs text-muted-foreground max-w-[200px] truncate">
                        {action.review_note ?? <span className="text-muted-foreground/50">—</span>}
                      </td>
                      <td className="p-3 text-xs text-muted-foreground">{action.reviewed_by ?? "—"}</td>
                      <td className="p-3 text-xs align-top">
                        <DecisionSnapshot snapshot={action.decision_snapshot} policyVersion={action.decision_policy_version} />
                      </td>
                      <td className="p-3 text-xs text-muted-foreground whitespace-nowrap">
                        {action.reviewed_at
                          ? format(new Date(action.reviewed_at), "MMM d, HH:mm")
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
