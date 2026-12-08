import type { CommitmentOffer } from '../types/commitments.js';
import type { CommitmentPaymentOption, CommitmentTerm } from '../types/query.js';

type OfferingClass = 'Standard' | 'Convertible';

/** AWS's offer term codes: the middle part of a price id
 *  (`<sku>.<offer term>.<rate>`), which is FOCUS `SkuPriceId` on a
 *  commitment's fee and unused lines. A code names a term, a payment option
 *  and an offering class, the same in every service's price list, and a
 *  savings plan's fee carries the code of the same term and payment. The
 *  legacy utilization offers (heavy, medium, light) are left out: they are
 *  none of the three payment options. */
const AWS_OFFER_TERMS: Readonly<Record<string, readonly [CommitmentTerm, CommitmentPaymentOption, OfferingClass]>> = {
  '4NA7Y494T4': ['OneYear', 'NoUpfront', 'Standard'],
  HU7G6KETJZ: ['OneYear', 'PartialUpfront', 'Standard'],
  '6QCMYABX3D': ['OneYear', 'AllUpfront', 'Standard'],
  BPH4J8HBKS: ['ThreeYears', 'NoUpfront', 'Standard'],
  '38NPMPTW36': ['ThreeYears', 'PartialUpfront', 'Standard'],
  NQ3QZPMQV9: ['ThreeYears', 'AllUpfront', 'Standard'],
  '7NE97W5U4E': ['OneYear', 'NoUpfront', 'Convertible'],
  CUZHX8X6JH: ['OneYear', 'PartialUpfront', 'Convertible'],
  VJWZNREJX2: ['OneYear', 'AllUpfront', 'Convertible'],
  Z2E3P23VKM: ['ThreeYears', 'NoUpfront', 'Convertible'],
  R5XV2EPZQZ: ['ThreeYears', 'PartialUpfront', 'Convertible'],
  MZU6U2429S: ['ThreeYears', 'AllUpfront', 'Convertible'],
  // The same offers under the codes some price lists (dedicated hosts) use.
  '6UMEV7DJNR': ['OneYear', 'NoUpfront', 'Standard'],
  JKEYCZ7TXH: ['OneYear', 'PartialUpfront', 'Standard'],
  AHT2P9WVDP: ['OneYear', 'AllUpfront', 'Standard'],
  PKMSUWYE48: ['ThreeYears', 'NoUpfront', 'Standard'],
  R6AKCSNU9E: ['ThreeYears', 'PartialUpfront', 'Standard'],
  A5N8VPGMRK: ['ThreeYears', 'AllUpfront', 'Standard'],
};

/** FOCUS `CommitmentDiscountType` of the commitments an offering class
 *  applies to. */
const RESERVATION = 'Reservation';

/** The offer a commitment's price id names, null when it names none the app
 *  knows: another provider's price id, or an offer outside the table. The
 *  offering class is a reservation's; any other commitment type has none. */
export function commitmentOffer(skuPriceId: string, commitmentType: string): CommitmentOffer | null {
  const code = skuPriceId.split('.')[1];
  const offer = code !== undefined && Object.hasOwn(AWS_OFFER_TERMS, code) ? AWS_OFFER_TERMS[code] : undefined;
  if (offer === undefined) return null;
  const [term, paymentOption, offeringClass] = offer;
  return { term, paymentOption, offeringClass: commitmentType === RESERVATION ? offeringClass : '' };
}
