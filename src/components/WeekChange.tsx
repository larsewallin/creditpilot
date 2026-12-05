import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { weekChangeLines, type WeekChangeRow } from "@/lib/weekChange";
export type { WeekChangeRow };

export function useWeekChanges(customerIds: string[]) {
  return useQuery({
    queryKey: ["week-change", [...customerIds].sort().join(",")],
    enabled: customerIds.length > 0,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("v_customer_week_change").select("*").in("customer_id", customerIds);
      if (error) throw error;
      return new Map<string, WeekChangeRow>((data ?? []).map((r: WeekChangeRow) => [r.customer_id, r]));
    },
  });
}

export function WeekChange({ row, companyName }: { row: WeekChangeRow | undefined; companyName?: string }) {
  if (!row) return null;
  const lines = weekChangeLines(row, companyName);
  return (
    <div className="rounded-md bg-muted/50 px-3 py-2">
      <p className="font-medium text-foreground mb-1">What changed in the last 7 days</p>
      <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
        {lines.map((l) => <li key={l}>{l}</li>)}
      </ul>
    </div>
  );
}
