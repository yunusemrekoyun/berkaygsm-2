import { useCallback } from "react";
import { orderApi } from "../../../api/orders";
import { getApiErrorMessage } from "../../../api/client";
import { useConfirm } from "../../ui/ConfirmDialog.jsx";
import {
  ORDER_STATUS_LABELS,
  describeStatusChange,
} from "../../../utils/orderStatusTransitions.js";

function ChangeSummary({ lines, extra }) {
  return (
    <div className="space-y-2">
      <p>Bu değişiklikle:</p>
      <ul className="list-disc space-y-1 pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {extra ? <p className="font-medium text-primary">{extra}</p> : null}
    </div>
  );
}

/**
 * Admin order status change with a confirmation that lists what will happen
 * (e-mail, MNG shipment, stock return). Resolves to
 * { order } on success, { order, error } on failure (order may be an updated
 * copy, e.g. with the shipment error), or null when the admin cancelled.
 */
export function useOrderStatusChange() {
  const confirm = useConfirm();

  return useCallback(
    async (order, nextStatus, { shipmentMode } = {}) => {
      if (!order || !nextStatus || nextStatus === order.status) return null;

      const manual = shipmentMode === "manual";
      const lines = manual
        ? [
            "MNG Kargo'da kayıt oluşturulmaz; gönderiyi MNG panelinden kendiniz oluşturmuş olmalısınız.",
            "Müşteriye \"Siparişiniz kargoya verildi\" e-postası gönderilir.",
          ]
        : describeStatusChange(order, nextStatus);
      const label = ORDER_STATUS_LABELS[nextStatus] || nextStatus;
      const ok = await confirm({
        title: manual
          ? "MNG kaydı olmadan kargolandı yap"
          : `Sipariş "${label}" durumuna alınsın mı?`,
        description: (
          <ChangeSummary
            lines={lines}
            extra={`Sipariş: ${order.orderNumber || order.id}`}
          />
        ),
        confirmText: nextStatus === "cancelled" ? "Siparişi iptal et" : "Onayla",
        tone: nextStatus === "cancelled" ? "danger" : "primary",
      });
      if (!ok) return null;

      try {
        const updated = await orderApi.adminUpdateStatus(order.id, {
          status: nextStatus,
          fromStatus: order.status,
          ...(manual ? { shipmentMode: "manual" } : {}),
        });
        return { order: updated };
      } catch (error) {
        return {
          order: error?.data?.order || null,
          error: getApiErrorMessage(error, "Durum güncellenemedi"),
        };
      }
    },
    [confirm]
  );
}
