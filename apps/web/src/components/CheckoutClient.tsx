'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { RequireAuth } from '@/components/RequireAuth';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { AddressView, OrderView } from '@/lib/api-types';
import { formatCurrency } from '@/lib/format';
import { loadRazorpayCheckoutSdk } from '@/lib/razorpay-sdk';

function createClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `chk-${crypto.randomUUID()}`;
  }
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function CheckoutContent() {
  const router = useRouter();
  const { user, cart, setCart, refreshCart } = useAuth();

  const [addresses, setAddresses] = useState<AddressView[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState('');
  const [loadingPage, setLoadingPage] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  // Inline new-address form state
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [phone, setPhone] = useState('');
  const [addressLine1, setAddressLine1] = useState('');
  const [addressLine2, setAddressLine2] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [isDefaultAddr, setIsDefaultAddr] = useState(true);
  const [savingAddress, setSavingAddress] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);

  // Order + Payment lifecycle state
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    createClientIdempotencyKey()
  );
  const [activeOrder, setActiveOrder] = useState<OrderView | null>(null);
  const [phase, setPhase] = useState<
    'idle' | 'creating_order' | 'opening_gateway' | 'verifying_payment' | 'awaiting_retry' | 'cancelled'
  >('idle');
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([apiClient.addresses.list(), refreshCart()])
      .then(([addrList]) => {
        if (cancelled) return;
        setAddresses(addrList);
        const preferred = addrList.find((a) => a.isDefault) ?? addrList[0];
        if (preferred) {
          setSelectedAddressId(preferred.id);
        } else {
          setShowAddressForm(true);
        }
        setPageError(null);
      })
      .catch((err) => {
        if (!cancelled) {
          setPageError(
            err instanceof ApiClientError ? err.message : 'Unable to prepare checkout data.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshCart]);

  const handleSaveAddress = async (e: FormEvent) => {
    e.preventDefault();
    setSavingAddress(true);
    setAddressError(null);
    try {
      const created = await apiClient.addresses.create({
        recipientName: recipientName.trim(),
        phone: phone.trim(),
        addressLine1: addressLine1.trim(),
        addressLine2: addressLine2.trim() ? addressLine2.trim() : null,
        city: city.trim(),
        state: stateName.trim(),
        postalCode: postalCode.trim(),
        country: 'IN',
        isDefault: isDefaultAddr,
      });
      setAddresses((prev) => {
        const next = isDefaultAddr ? prev.map((a) => ({ ...a, isDefault: false })) : prev;
        return [created, ...next];
      });
      setSelectedAddressId(created.id);
      setShowAddressForm(false);
      setRecipientName('');
      setPhone('');
      setAddressLine1('');
      setAddressLine2('');
      setCity('');
      setStateName('');
      setPostalCode('');
    } catch (err) {
      setAddressError(
        err instanceof ApiClientError ? err.message : 'Failed to save delivery address.'
      );
    } finally {
      setSavingAddress(false);
    }
  };

  const handleDeleteAddress = async (addressId: string) => {
    setPageError(null);
    try {
      await apiClient.addresses.remove(addressId);
      setAddresses((prev) => {
        const remaining = prev.filter((a) => a.id !== addressId);
        if (selectedAddressId === addressId) {
          setSelectedAddressId(remaining[0]?.id ?? '');
        }
        return remaining;
      });
    } catch (err) {
      setPageError(
        err instanceof ApiClientError ? err.message : 'Failed to remove address.'
      );
    }
  };

  const launchRazorpayForOrder = async (order: OrderView) => {
    setPhase('opening_gateway');
    setCheckoutError(null);

    try {
      const paymentOrder = await apiClient.payments.createRazorpayOrder(order.id);
      const Razorpay = await loadRazorpayCheckoutSdk();

      const rzp = new Razorpay({
        key: paymentOrder.keyId,
        amount: paymentOrder.amountPaise,
        currency: paymentOrder.currency,
        name: 'NEXORA',
        description: `Order ${order.orderNumber}`,
        order_id: paymentOrder.providerOrderId,
        prefill: {
          name: user?.name ?? order.shippingAddress.recipientName,
          email: user?.email,
          contact: order.shippingAddress.recipientPhone,
        },
        theme: {
          color: '#168875',
        },
        handler: (response) => {
          void (async () => {
            setPhase('verifying_payment');
            setCheckoutError(null);
            try {
              await apiClient.payments.verifyRazorpayPayment({
                orderId: order.id,
                paymentId: paymentOrder.paymentId,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
              });
              router.push(`/orders/${encodeURIComponent(order.id)}`);
            } catch (verifyErr) {
              setPhase('awaiting_retry');
              setCheckoutError(
                verifyErr instanceof ApiClientError
                  ? verifyErr.message
                  : 'Payment verification did not succeed on the server. You can retry safely below.'
              );
            }
          })();
        },
        modal: {
          ondismiss: () => {
            setPhase((current) =>
              current === 'verifying_payment' ? current : 'awaiting_retry'
            );
            setCheckoutError(
              'Payment window dismissed. Your order remains reserved in PENDING_PAYMENT until expiry.'
            );
          },
        },
      });

      rzp.on('payment.failed', (failure) => {
        setPhase('awaiting_retry');
        setCheckoutError(
          failure.error?.description ?? 'Payment failed at gateway. You can retry or cancel this order.'
        );
      });

      rzp.open();
    } catch (err) {
      setPhase('awaiting_retry');
      setCheckoutError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to initialize Razorpay payment.'
      );
    }
  };

  const handlePlaceOrderAndPay = async () => {
    if (activeOrder && activeOrder.status === 'PENDING_PAYMENT') {
      await launchRazorpayForOrder(activeOrder);
      return;
    }

    if (!selectedAddressId) {
      setCheckoutError('Select or create a delivery address before placing your order.');
      return;
    }

    setPhase('creating_order');
    setCheckoutError(null);

    try {
      const createdOrder = await apiClient.orders.checkout({
        addressId: selectedAddressId,
        idempotencyKey,
      });
      setActiveOrder(createdOrder);
      setCart(null);
      await launchRazorpayForOrder(createdOrder);
    } catch (err) {
      setPhase('idle');
      setCheckoutError(
        err instanceof ApiClientError ? err.message : 'Checkout failed. Please try again.'
      );
    }
  };

  const handleCancelActiveOrder = async () => {
    if (!activeOrder) return;
    setCheckoutError(null);
    try {
      const cancelled = await apiClient.orders.cancel(activeOrder.id);
      setActiveOrder(cancelled);
      setPhase('cancelled');
      setIdempotencyKey(createClientIdempotencyKey());
    } catch (err) {
      setCheckoutError(
        err instanceof ApiClientError ? err.message : 'Unable to cancel order.'
      );
    }
  };

  const cartItems = cart?.items ?? [];
  const busy =
    phase === 'creating_order' ||
    phase === 'opening_gateway' ||
    phase === 'verifying_payment';

  if (loadingPage) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-12 sm:px-6">
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Preparing checkout...
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
      <div className="mb-8 border-b border-[var(--nexora-border)] pb-6 space-y-1.5">
        <Badge variant="teal">Secure Checkout</Badge>
        <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
          Delivery &amp; Payment
        </h1>
      </div>

      {pageError && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-4 py-3 text-xs text-[var(--nexora-fg)]"
        >
          {pageError}
        </div>
      )}

      {/* Post-checkout Pending / Retry / Cancelled Order Panel */}
      {activeOrder ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant={activeOrder.status === 'CANCELLED' ? 'sand' : 'teal'}>
                {activeOrder.status}
              </Badge>
              <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                {activeOrder.orderNumber}
              </span>
            </div>
            <CardTitle className="font-serif text-2xl font-normal">
              {phase === 'verifying_payment'
                ? 'Verifying Payment Signature...'
                : activeOrder.status === 'CANCELLED'
                  ? 'Order Cancelled'
                  : 'Order Reserved — Awaiting Payment'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-lg border border-[var(--nexora-border)] bg-[var(--nexora-surface-muted)] p-4 space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Subtotal</span>
                <span className="font-mono">{formatCurrency(activeOrder.subtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Shipping</span>
                <span className="font-mono">{formatCurrency(activeOrder.shippingTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Tax</span>
                <span className="font-mono">{formatCurrency(activeOrder.taxTotal)}</span>
              </div>
              <div className="flex justify-between border-t border-[var(--nexora-border)] pt-2 font-semibold">
                <span>Total Due</span>
                <span className="font-mono">{formatCurrency(activeOrder.grandTotal)}</span>
              </div>
            </div>

            {checkoutError && (
              <p
                role="alert"
                className="rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3.5 py-2.5 text-xs text-[var(--nexora-fg)]"
              >
                {checkoutError}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              {activeOrder.status === 'PENDING_PAYMENT' && (
                <>
                  <Button
                    variant="primary"
                    onClick={() => void launchRazorpayForOrder(activeOrder)}
                    disabled={busy}
                  >
                    {phase === 'verifying_payment'
                      ? 'Verifying...'
                      : phase === 'opening_gateway'
                        ? 'Opening Razorpay...'
                        : 'Retry Payment'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => void handleCancelActiveOrder()}
                    disabled={busy}
                  >
                    Cancel Order
                  </Button>
                </>
              )}
              <Link
                href={`/orders/${encodeURIComponent(activeOrder.id)}`}
                className="inline-flex h-10 items-center rounded-lg border border-[var(--nexora-border-strong)] px-4 text-sm font-medium text-[var(--nexora-fg)] hover:border-[var(--nexora-accent-ink)] transition-colors"
              >
                View Order Details
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : cartItems.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-14 text-center">
            <Badge variant="outline">Empty Cart</Badge>
            <h2 className="font-serif text-2xl text-[var(--nexora-fg)]">
              Nothing in your cart to check out
            </h2>
            <Link
              href="/"
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)]"
            >
              Browse Storefront
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-8 lg:grid-cols-12">
          {/* Delivery Address Selection & Creation */}
          <div className="space-y-6 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-2xl text-[var(--nexora-fg)]">
                Delivery Address
              </h2>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowAddressForm((v) => !v)}
              >
                {showAddressForm ? 'Hide Form' : '+ Add Address'}
              </Button>
            </div>

            {addresses.length > 0 && (
              <div className="space-y-3" role="radiogroup" aria-label="Saved addresses">
                {addresses.map((addr) => {
                  const selected = addr.id === selectedAddressId;
                  return (
                    <div
                      key={addr.id}
                      className={`rounded-xl border p-4 transition-colors ${
                        selected
                          ? 'border-[var(--nexora-accent-ink)] bg-[var(--nexora-accent-soft)]'
                          : 'border-[var(--nexora-border)] bg-[var(--nexora-surface)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex flex-1 cursor-pointer items-start gap-3">
                          <input
                            type="radio"
                            name="deliveryAddress"
                            value={addr.id}
                            checked={selected}
                            onChange={() => setSelectedAddressId(addr.id)}
                            className="mt-1 accent-[var(--nexora-accent)]"
                          />
                          <div className="space-y-1 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-[var(--nexora-fg)]">
                                {addr.recipientName}
                              </span>
                              {addr.isDefault && <Badge variant="teal">Default</Badge>}
                            </div>
                            <p className="text-xs text-[var(--nexora-fg-muted)]">
                              {addr.addressLine1}
                              {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}
                            </p>
                            <p className="text-xs text-[var(--nexora-fg-muted)]">
                              {addr.city}, {addr.state} {addr.postalCode} ({addr.country}) ·{' '}
                              <span className="font-mono">{addr.phone}</span>
                            </p>
                          </div>
                        </label>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDeleteAddress(addr.id)}
                          aria-label={`Delete address for ${addr.recipientName}`}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {showAddressForm && (
              <Card>
                <CardHeader>
                  <CardTitle className="font-serif text-xl font-normal">
                    New Delivery Address
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleSaveAddress} className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="addr-name" className="text-xs font-medium">
                        Recipient name
                      </label>
                      <Input
                        id="addr-name"
                        required
                        value={recipientName}
                        onChange={(e) => setRecipientName(e.target.value)}
                        placeholder="Ada Lovelace"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="addr-phone" className="text-xs font-medium">
                        Phone
                      </label>
                      <Input
                        id="addr-phone"
                        required
                        minLength={5}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+919876543210"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <label htmlFor="addr-line1" className="text-xs font-medium">
                        Address line 1
                      </label>
                      <Input
                        id="addr-line1"
                        required
                        value={addressLine1}
                        onChange={(e) => setAddressLine1(e.target.value)}
                        placeholder="42 Indiranagar 100ft Road"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <label htmlFor="addr-line2" className="text-xs font-medium">
                        Address line 2 (optional)
                      </label>
                      <Input
                        id="addr-line2"
                        value={addressLine2}
                        onChange={(e) => setAddressLine2(e.target.value)}
                        placeholder="Apartment / Floor"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="addr-city" className="text-xs font-medium">
                        City
                      </label>
                      <Input
                        id="addr-city"
                        required
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        placeholder="Bengaluru"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="addr-state" className="text-xs font-medium">
                        State
                      </label>
                      <Input
                        id="addr-state"
                        required
                        value={stateName}
                        onChange={(e) => setStateName(e.target.value)}
                        placeholder="Karnataka"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="addr-postal" className="text-xs font-medium">
                        Postal code
                      </label>
                      <Input
                        id="addr-postal"
                        required
                        minLength={2}
                        value={postalCode}
                        onChange={(e) => setPostalCode(e.target.value)}
                        placeholder="560038"
                      />
                    </div>
                    <div className="flex items-center gap-2 pt-5">
                      <input
                        id="addr-default"
                        type="checkbox"
                        checked={isDefaultAddr}
                        onChange={(e) => setIsDefaultAddr(e.target.checked)}
                        className="accent-[var(--nexora-accent)]"
                      />
                      <label htmlFor="addr-default" className="text-xs text-[var(--nexora-fg)]">
                        Set as default address
                      </label>
                    </div>

                    {addressError && (
                      <p role="alert" className="sm:col-span-2 text-xs text-[var(--nexora-sand-ink)]">
                        {addressError}
                      </p>
                    )}

                    <div className="sm:col-span-2">
                      <Button type="submit" variant="secondary" disabled={savingAddress}>
                        {savingAddress ? 'Saving Address...' : 'Save Delivery Address'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            )}
          </div>

          {/* Checkout Summary */}
          <div className="lg:col-span-5">
            <Card>
              <CardHeader>
                <CardTitle className="font-serif text-2xl font-normal">
                  Checkout Summary
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <ul className="divide-y divide-[var(--nexora-border)] text-sm">
                  {cartItems.map((item) => (
                    <li key={item.id} className="flex justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium text-[var(--nexora-fg)]">{item.productName}</p>
                        <p className="text-xs text-[var(--nexora-fg-muted)]">
                          {item.variantName} × {item.quantity}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-medium">
                        {formatCurrency(item.lineTotal)}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="border-t border-[var(--nexora-border)] pt-4 space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-[var(--nexora-fg-muted)]">Cart Subtotal</span>
                    <span className="font-mono font-semibold">
                      {formatCurrency(cart?.subtotal ?? '0.00')}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--nexora-fg-muted)]">
                    Authoritative tax, shipping, and total are computed by the server when your order is locked.
                  </p>
                </div>

                {checkoutError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3.5 py-2.5 text-xs text-[var(--nexora-fg)]"
                  >
                    {checkoutError}
                  </p>
                )}

                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={!selectedAddressId || busy}
                  onClick={() => void handlePlaceOrderAndPay()}
                >
                  {phase === 'creating_order'
                    ? 'Reserving Inventory...'
                    : phase === 'opening_gateway'
                      ? 'Initializing Razorpay...'
                      : phase === 'verifying_payment'
                        ? 'Verifying Payment...'
                        : 'Place Order & Pay'}
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </main>
  );
}

export default function CheckoutPage() {
  return (
    <RequireAuth>
      <CheckoutContent />
    </RequireAuth>
  );
}
