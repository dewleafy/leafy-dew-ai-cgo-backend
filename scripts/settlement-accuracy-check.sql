-- Settlement accuracy check (read-only). Compares the calculator's stored fee prediction with the fees
-- Amazon actually charged on clean, single-unit orders. Targets: per product within Rs 5 per unit,
-- monthly total within 2%. Run in the Supabase SQL editor.
with ord as (
 select amazon_order_id, max(sku) sku, coalesce(date_trunc('month', min(posted_date)), date '2026-01-01') mth,
  sum(quantity_purchased) filter (where amount_description='Principal' and transaction_type='Order') qty,
  bool_or(transaction_type in ('Refund','Cancellation')) bad,
  -sum(amount) filter (where amount_description='Amazon Easy Ship Charges') ship_ex,
  -sum(amount) filter (where transaction_type='Order' and amount_type in ('ItemFees','ItemTCS')) fee_item,
  -sum(amount) filter (where amount_description in ('Amazon Easy Ship Charges','MFNPostagePurchaseCompleteIGST')) fee_ship
 from amazon_sp_settlements where amazon_order_id is not null group by 1),
good as (select * from ord where not bad and qty=1 and sku is not null and ship_ex is not null),
learn as (select sku, percentile_cont(0.5) within group (order by ship_ex) med_ship from good group by sku having count(*)>=3),
cmp as (
 select g.sku, g.mth, (g.fee_item + g.fee_ship) actual_fee,
  (e.selling_price - e.real_cash_today) old_fee,
  (e.selling_price - e.real_cash_today) - 1.18*(e.shipping_fee_estimate - l.med_ship) - 1.18*10 new_fee
 from good g join learn l on l.sku=g.sku join amazon_product_economics e on e.sku=g.sku)
select sku, count(*) orders, round(avg(actual_fee)::numeric,2) actual, round(avg(old_fee)::numeric,2) old_pred,
 round(avg(new_fee)::numeric,2) new_pred, round((avg(new_fee)-avg(actual_fee))::numeric,2) new_error
from cmp group by sku order by orders desc;
