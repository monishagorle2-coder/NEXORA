import { AdminOrderDetailClient } from '@/components/AdminOrderDetailClient';

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = await params;
  return <AdminOrderDetailClient orderId={decodeURIComponent(orderId)} />;
}
