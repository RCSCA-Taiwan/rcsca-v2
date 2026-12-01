import type {SupabaseClient} from '@supabase/supabase-js';
import type {Database,Json} from './database.types';
import {getSupabaseBrowserClient} from './supabase-browser';
type D=Omit<Database,'public'>&{public:Omit<Database['public'],'Functions'>&{Functions:Database['public']['Functions']&{
 reward_cancellation_list:{Args:{p_manage:boolean};Returns:Json};
 reward_cancellation_action:{Args:{p_redemption:string;p_action:string;p_note:string};Returns:undefined};
 reward_available_slots:{Args:{p_reward:string};Returns:Json};
 reward_submit_fulfillment:{Args:{p_reward:string;p_slot:string|null;p_details:Json;p_consent:boolean};Returns:string};
 reward_fulfillment_list:{Args:{p_manage:boolean};Returns:Json};
 reward_fulfillment_action:{Args:{p_redemption:string;p_action:string;p_note?:string;p_slot?:string|null;p_carrier?:string;p_tracking?:string};Returns:undefined};
 admin_reward_fulfillment_catalog:{Args:Record<PropertyKey,never>;Returns:Json};
 admin_upsert_reward_with_fulfillment:{Args:{p_catalog:Json;p_settings:Json};Returns:string};
 partner_service_share_workspace_v2:{Args:Record<PropertyKey,never>;Returns:Json};
 service_share_photo_paths_v2:{Args:{p_plan:string};Returns:string[]};
 partner_submit_service_share_with_photos_v2:{Args:{p_operation:string;p_enterprise:string;p_title:string;p_description:string;p_specification:string;p_year:number;p_quarter:number|null;p_quantity:number;p_reference_value:number;p_reference_evidence:string;p_photos:string[]};Returns:string};
 admin_request_service_share_supplement_v2:{Args:{p_plan:string;p_operation:string;p_expected_updated_at:string;p_note:string};Returns:string};
 partner_resubmit_service_share_with_photos_v2:{Args:{p_plan:string;p_request:string;p_operation:string;p_content:string;p_photos:string[]};Returns:string};
 admin_service_share_plan_queue_v2:{Args:{p_enterprise_search:string};Returns:Json};
 admin_create_service_share_plan_v2:{Args:{p_operation:string;p_enterprise:string;p_title:string;p_description:string;p_year:number;p_quarter:number|null;p_quantity:number;p_reference_value:number;p_reference_evidence:string};Returns:string};
 admin_review_service_share_plan_version_v2:{Args:{p_plan:string;p_operation:string;p_decision:string;p_points:number|null;p_note:string;p_expected_policy:string|null;p_expected_suggestion:number|null;p_expected_updated_at:string};Returns:string};
 admin_product_intake_workspace_v2:{Args:Record<PropertyKey,never>;Returns:Json};
 admin_verify_product_intake_v2:{Args:{p_plan:string;p_operation:string;p_quantity:number;p_batch:string;p_expires_on:string|null;p_note:string};Returns:string};
 admin_confirmable_service_plans_v2:{Args:Record<PropertyKey,never>;Returns:{plan_id:string;title:string;enterprise_name:string;period_year:number;period_quarter:number|null;approved_points:number}[]};
 admin_verify_service_capacity_v2:{Args:{p_plan:string;p_operation:string;p_quantity:number;p_reference:string};Returns:string};
 admin_confirmed_service_receipts_v2:{Args:Record<PropertyKey,never>;Returns:{receipt_id:string;title:string;enterprise_name:string;verified_quantity:number;entered_quantity:number}[]};
 admin_confirmed_service_intake_v2:{Args:{p_receipt:string;p_operation:string;p_service_kind:string;p_booking_conditions:string;p_included_services:string};Returns:undefined};
 admin_reward_slot_add:{Args:{p_reward:string;p_starts:string;p_ends:string;p_capacity:number};Returns:string};
}}};
export function getFulfillmentClient(){return getSupabaseBrowserClient() as unknown as SupabaseClient<D>;}
