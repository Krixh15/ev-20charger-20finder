export type UserRole = "driver" | "host" | "admin";
export type PublicSignupRole = "driver" | "host";

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  is_approved: boolean;
  is_staff: boolean;
}

export interface CsrfResponse {
  csrfToken: string;
}

export interface AuthUserResponse {
  user: AuthUser;
}

export interface SignupResponse {
  message: string;
}

export interface LogoutResponse {
  status: string;
}

export type PlugType = "type2" | "ccs" | "chademo";
export type PricingType = "free" | "paid" | "unknown";

export interface PrivateCharger {
  id: number;
  title: string;
  description: string;
  address: string;
  lat: number | null;
  lng: number | null;
  plug_type: PlugType;
  price_per_hour: string;
  rating: number;
  photo_url: string;
  is_busy_now: boolean;
}

export interface HostCharger extends PrivateCharger {
  is_active: boolean;
  is_approved: boolean;
  created_at: string;
}

export interface PublicCharger {
  id: number | null;
  title: string;
  address: string;
  town: string;
  lat: number;
  lng: number;
  pricing_type: PricingType;
  usage_cost: string;
  connections: string[];
}

export interface ChargersApiResponse {
  private: PrivateCharger[];
  public: PublicCharger[];
  public_error: boolean;
}

export interface ChargerSlot {
  start: string;
  end: string;
}

export interface ChargerSlotsResponse {
  date: string;
  busy_slots: ChargerSlot[];
}

export type BookingStatus = "created" | "paid" | "cancelled" | "completed";
export type RefundStatus = "none" | "requested" | "refunded";

export interface BookingItem {
  id: number;
  charger_id: number;
  charger_title: string;
  charger_address: string;
  charger_plug_type: PlugType;
  driver_id: number;
  driver_name: string;
  start: string;
  end: string;
  amount: string;
  platform_fee: string;
  host_earning: string;
  status: BookingStatus;
  expires_at: string | null;
  refund_status: RefundStatus;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_refund_id: string;
  created_at: string;
}

export interface RazorpayOrderResponse {
  order_id: string;
  amount_paise: number;
  key_id: string;
  dummy_mode: boolean;
}

export interface WalletSummary {
  pending_balance: string;
  withdrawable_balance: string;
  total_earned: string;
  reserved_or_paid_out: string;
}

export type PayoutMethod = "upi" | "bank";
export type WithdrawalStatus = "pending" | "paid" | "rejected";

export interface WithdrawalItem {
  id: number;
  amount: string;
  payout_method: PayoutMethod;
  payout_destination: string;
  status: WithdrawalStatus;
  admin_note: string;
  created_at: string;
  processed_at: string | null;
}

export interface HostWalletResponse {
  summary: WalletSummary;
  withdrawals: WithdrawalItem[];
}

/**
 * Legacy Open Charge Map type retained while ChargerMap.tsx awaits Task 8 migration.
 */
export interface ChargerLocation {
  ID: number;
  AddressInfo: {
    Latitude: number;
    Longitude: number;
    Title: string;
    Town?: string;
  };
}

export type ChargersResponse = ChargerLocation[];
