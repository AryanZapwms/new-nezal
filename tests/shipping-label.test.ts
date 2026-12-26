import { describe, it, expect } from "vitest"
import { shippingLabel } from "@/lib/shipping-label"

const checkout = { paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "cod", paymentStatus: "pending", shiprocketOrderId: 1 }

describe("shippingLabel", () => {
  it.each([
    ["COD sent, no AWB", { paymentMethod: "cod", shiprocketOrderId: 1 }, "Sent to Shiprocket"],
    ["empty AWB", { paymentMethod: "cod", shiprocketOrderId: 1, awbCode: "" }, "Sent to Shiprocket"],
    ["COD with AWB", { paymentMethod: "cod", shiprocketOrderId: 1, awbCode: "A1" }, "Shipped"],
    ["prepaid sent, no AWB", { paymentMethod: "razorpay", paymentStatus: "completed", shiprocketOrderId: 1, awbCode: null }, "Sent to Shiprocket"],
    ["checkout sent, no AWB", { ...checkout, shiprocketLogisticsOrderId: 2 }, "Sent to Shiprocket"],
    ["checkout with AWB", { ...checkout, shiprocketLogisticsOrderId: 2, awbCode: "A1" }, "Shipped"],
    ["checkout COD, only the checkout id", checkout, "Processing…"],
    ["checkout not paid, only the checkout id", { ...checkout, shiprocketPaymentType: null }, "Awaiting payment"],
    ["paid, not sent", { paymentMethod: "ccavenue", paymentStatus: "completed" }, "Processing…"],
    ["not paid", { paymentMethod: "ccavenue", paymentStatus: "pending" }, "Awaiting payment"],
  ])("%s", (_name, order, label) => {
    expect(shippingLabel(order)).toBe(label)
  })
})
