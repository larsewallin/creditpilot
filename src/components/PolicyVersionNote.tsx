import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { policyChangesSince, type HistoryRow } from "@/lib/policyChanges";

/** The policy's change history (Settings › Credit policy), read once and shared by every card. */
function usePolicyHistory() {
  return useQuery({
    queryKey: ["policy-history"],
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await supabase.from("company_settings_history").select("id, key, value, changed_at")
        .or("key.like.policy.%,key.like.onboarding.%").order("id").limit(2000);
      return (data ?? []) as HistoryRow[];
    },
  });
}

/**
 * Which Credit Policy a proposal or event was made under, and what has changed in it since, so an
 * old decision can be read against the rules that were live at the time.
 */
export function PolicyVersionNote({ version, what = "proposed" }: { version: number | null | undefined; what?: string }) {
  const { data: history } = usePolicyHistory();
  if (version == null || !history) return null;
  const changes = policyChangesSince(history, version);
  if (changes.length === 0) {
    return <p className="text-[10px] text-muted-foreground">Made under the current Credit Policy: no rule has changed since it was {what}.</p>;
  }
  return (
    <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px]">
      <p className="font-medium text-foreground">The Credit Policy has changed since this was {what}:</p>
      <ul className="mt-1 list-disc pl-4 text-muted-foreground">
        {changes.slice(0, 6).map((c) => (
          <li key={c.label}>{c.label}: {c.before} then, {c.after} now (changed {format(new Date(c.changed_at), "MMM d")})</li>
        ))}
        {changes.length > 6 && <li>and {changes.length - 6} more (Settings › Credit policy)</li>}
      </ul>
    </div>
  );
}
