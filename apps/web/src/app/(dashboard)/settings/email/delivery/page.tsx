import { DeliveryLog } from "@/features/email-outbox/DeliveryLog";
import { SuppressionList } from "@/features/email-outbox/SuppressionList";
import { listDeliveryLog, listSuppressions } from "@/features/email-outbox/service";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/** Email & messages → Delivery: what was sent, what failed, and who is suppressed. */
export default async function EmailDeliverySettingsPage() {
  const { organization } = await requirePagePermission("settings:edit");
  const [deliveryLog, suppressions] = await Promise.all([
    listDeliveryLog({ workspaceId: organization.id, filter: "all", page: 1 }),
    listSuppressions(organization.id),
  ]);

  return (
    <div className="space-y-6">
      <DeliveryLog initial={deliveryLog} />
      <SuppressionList initial={suppressions} />
    </div>
  );
}
