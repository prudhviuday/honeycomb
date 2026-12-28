export interface Profile {
  id: string;
  user_id: string;
  display_name: string;
  avatar_url: string;
  city: string;
  phone: string;
  created_at: string;
  updated_at: string;
}

export interface Campaign {
  id: string;
  title: string;
  movie_title: string;
  description: string;
  hero_image_url: string;
  /** Status of the movie record, independent of whether its campaign is active. */
  movie_active?: boolean;
  /** Official trailer URL stored on the movie record (falls back to campaign media). */
  trailer_url?: string | null;
  /** Ordered poster URL list; hero_image_url remains the primary/first poster for older surfaces. */
  movie_poster_urls?: string[];
  movie_language?: string | null;
  movie_release_date?: string | null;
  movie_genre?: string | null;
  movie_synopsis?: string | null;
  movie_directors?: string[];
  movie_cast?: string[];
  movie_still_urls?: string[];
  active: boolean;
  starts_at: string;
  ends_at: string;
  created_at: string;
}

export interface CampaignUser {
  id: string;
  campaign_id: string;
  user_id: string;
  points: number;
  joined_at: string;
}

export interface Location {
  id: string;
  campaign_id: string;
  name: string;
  address: string;
  description?: string | null;
  latitude: number;
  longitude: number;
  category: string;
  is_active: boolean;
}

export interface InteractionSource {
  id: string;
  campaign_id: string;
  location_id: string | null;
  name: string;
  source_type: string;
  points: number;
  is_active: boolean;
}

export interface QRCode {
  id: string;
  campaign_id: string;
  interaction_source_id: string | null;
  code: string;
}

export interface Scan {
  id: string;
  campaign_id: string;
  user_id: string;
  qr_code_id: string | null;
  interaction_source_id: string | null;
  points_awarded: number;
  created_at: string;
}

export interface PointTransaction {
  id: string;
  campaign_id: string;
  user_id: string;
  points: number;
  reason: string;
  scan_id: string | null;
  created_at: string;
}

export interface Mission {
  id: string;
  campaign_id: string;
  title: string;
  description: string;
  mission_type: string;
  target_count: number;
  points_reward: number;
  icon_name: string;
  is_active: boolean;
  starts_at: string;
  ends_at: string;
  verification_action?: string;
  verification_config?: Record<string, unknown>;
  ui_component?: string;
  ui_config?: Record<string, unknown>;
}

export interface MissionProgress {
  id: string;
  mission_id: string;
  user_id: string;
  campaign_id: string;
  progress: number;
  completed: boolean;
  completed_at: string | null;
}

export interface Reward {
  id: string;
  campaign_id: string;
  title: string;
  description: string;
  reward_type: 'guaranteed' | 'lucky_draw';
  points_required: number;
  image_url: string;
  stock: number;
  is_active: boolean;
}

export interface RewardEntry {
  id: string;
  campaign_id: string;
  user_id: string;
  reward_id: string;
  entries: number;
  reason: string;
  created_at: string;
}

export interface RewardClaim {
  id: string;
  campaign_id: string;
  user_id: string;
  reward_id: string;
  status: 'pending' | 'approved' | 'delivered' | 'rejected';
  claim_code: string;
  points_used: number;
  created_at: string;
}

export interface Badge {
  id: string;
  campaign_id: string;
  name: string;
  description: string;
  icon_name: string;
  requirement: string;
}

export interface UserBadge {
  id: string;
  badge_id: string;
  user_id: string;
  campaign_id: string;
  earned_at: string;
}

export interface ReferralCode {
  id: string;
  campaign_id: string;
  user_id: string;
  code: string;
}

export interface Referral {
  id: string;
  campaign_id: string;
  referrer_id: string;
  referee_id: string | null;
  code: string;
  status: 'pending' | 'completed' | 'rewarded';
  points_awarded: number;
  created_at: string;
}

export interface ActivityEvent {
  /** UUID primary key; use activity_number for compact display/exports. */
  id: string;
  /** Sequential numeric ID for this individual activity occurrence. Not guaranteed gapless. */
  activity_number: number;
  /** Compact numeric category ID; maps to public.activity_event_types.id. */
  event_type_id: number;
  campaign_id: string | null;
  user_id: string | null;
  event_type: string | null;
  entity_type: string | null;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  event_key?: string | null;
  origin?: string;
  created_at: string;
}

export interface LeaderboardEntry {
  id: string;
  campaign_id: string;
  user_id: string;
  display_name: string;
  avatar_url: string;
  points: number;
  rank: number;
}

/** Public display fields returned by the authenticated overall leaderboard RPC. */
export interface OverallLeaderboardEntry {
  id: string;
  user_id: string;
  display_name: string;
  avatar_url: string;
  points: number;
  rank: number;
}
