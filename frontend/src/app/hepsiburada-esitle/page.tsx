import { redirect } from 'next/navigation';

// Eski adres: ekran artık Hepsiburada, n11 ve Trendrum'u birlikte kapsıyor
export default function HepsiburadaEsitleRedirect() {
  redirect('/pazaryeri-esitle');
}
