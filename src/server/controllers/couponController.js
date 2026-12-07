import mongoose from "mongoose";
import { normalizeCouponCodeInput } from "../utils/couponEngine.js";
import {
  createCouponWithAssignments,
  deleteCouponWithHistory,
  listCouponsWithStats,
  updateCouponWithAssignments,
} from "../services/coupons/couponAdminService.js";
import { listUserCoupons } from "../services/coupons/couponWalletService.js";
import { previewCouponPricing } from "../services/coupons/couponPreviewService.js";

export async function listMyCoupons(req, res) {
  try {
    const userId = req.userId;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(401).json({ message: "Giriş gerekli" });
    }

    const coupons = await listUserCoupons(userId);
    res.json({ coupons });
  } catch (error) {
    res.status(500).json({ message: error.message || "Kuponlar alınamadı" });
  }
}

export async function listCoupons(req, res) {
  try {
    const coupons = await listCouponsWithStats();
    res.json({ coupons });
  } catch (error) {
    res.status(500).json({ message: error.message || "Kuponlar listelenemedi" });
  }
}

export async function createCoupon(req, res) {
  try {
    const result = await createCouponWithAssignments(req.body, req.userId);
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ message: error.message || "Kupon oluşturulamadı" });
  }
}

export async function updateCoupon(req, res) {
  try {
    const { id } = req.params;
    const result = await updateCouponWithAssignments(id, req.body, req.userId);
    if (!result) {
      return res.status(404).json({ message: "Kupon bulunamadı" });
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ message: error.message || "Kupon güncellenemedi" });
  }
}

export async function deleteCoupon(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Geçersiz kupon id" });
    }
    await deleteCouponWithHistory(id);
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ message: error.message || "Kupon silinemedi" });
  }
}

export async function applyCoupon(req, res) {
  try {
    const { code, items = [], subtotal = 0 } = req.body || {};
    const normalizedCode = normalizeCouponCodeInput(code);
    if (!normalizedCode) {
      return res.status(400).json({ message: "Kupon kodu gerekli" });
    }

    const pricing = await previewCouponPricing({
      userId: req.userId,
      code: normalizedCode,
      items,
      subtotal,
    });

    if (!pricing.coupon?.applicable || pricing.coupon.discountAmount <= 0) {
      if (
        Number(pricing.coupon?.eligibleSubtotal || 0) <
        Number(pricing.coupon?.minSubtotal || 0)
      ) {
        return res.status(400).json({
          message: `Kupon için minimum ara toplam ${pricing.coupon.minSubtotal} olmalı`,
          details: {
            reason: "minSubtotal",
            minSubtotal: pricing.coupon.minSubtotal,
            eligibleSubtotal: pricing.coupon.eligibleSubtotal || 0,
          },
        });
      }
      return res.status(400).json({
        message: "Kupon bu sepet için uygulanamıyor",
        details: {
          reason: "notApplicable",
          eligibleSubtotal: pricing.coupon?.eligibleSubtotal || 0,
        },
      });
    }

    res.json({ coupon: pricing.coupon });
  } catch (error) {
    const status = Number(error?.status || 0) || 400;
    const payload = { message: error.message || "Kupon uygulanamadı" };
    if (error?.details) payload.details = error.details;
    res.status(status).json(payload);
  }
}
