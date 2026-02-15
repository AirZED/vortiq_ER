use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::commit_and_undelegate_accounts;

declare_id!("DL3wz7fqLe1Dx8X1CHensGFs2qVKkr4F2FzC6UVf8MVw");

pub const PLAYER_SEED: &[u8] = b"playerd2";

#[ephemeral]
#[program]
pub mod random_dice_delegated {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        msg!(
            "Initializing player account: {:?}",
            ctx.accounts.player.key()
        );
        let player = &mut ctx.accounts.player;
        player.obstacles_killed = 0;
        player.score = 0;
        player.total_time_played_ms = 0;
        player.movement_count = 0;
        Ok(())
    }

    /// Record a game session result - adds to lifetime totals
    pub fn record_session(
        ctx: Context<RecordSession>,
        obstacles_killed: u32,
        session_score: u64,
        time_played_ms: u64,
        movements: u32,
    ) -> Result<()> {
        let player = &mut ctx.accounts.player;
        player.obstacles_killed = player.obstacles_killed.saturating_add(obstacles_killed);
        player.score = player.score.saturating_add(session_score);
        player.total_time_played_ms = player.total_time_played_ms.saturating_add(time_played_ms);
        player.movement_count = player.movement_count.saturating_add(movements);
        msg!(
            "Session recorded: +{} kills, +{} score, +{}ms, +{} moves",
            obstacles_killed,
            session_score,
            time_played_ms,
            movements
        );
        Ok(())
    }

    /// Delegate the player account to ephemeral rollup for fast on-chain updates
    pub fn delegate(ctx: Context<DelegateInput>) -> Result<()> {
        ctx.accounts.delegate_player(
            &ctx.accounts.user,
            &[PLAYER_SEED, &ctx.accounts.user.key().to_bytes().as_slice()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Undelegate - commits state back to base chain
    pub fn undelegate(ctx: Context<Undelegate>) -> Result<()> {
        commit_and_undelegate_accounts(
            &ctx.accounts.payer,
            vec![&ctx.accounts.user.to_account_info()],
            &ctx.accounts.magic_context,
            &ctx.accounts.magic_program,
        )?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + 4 + 8 + 8 + 4,
        seeds = [PLAYER_SEED, payer.key().to_bytes().as_slice()],
        bump
    )]
    pub player: Account<'info, Player>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordSession<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [PLAYER_SEED, payer.key().to_bytes().as_slice()],
        bump
    )]
    pub player: Account<'info, Player>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateInput<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, del, seeds = [PLAYER_SEED, user.key().to_bytes().as_slice()], bump)]
    pub player: Account<'info, Player>,
}

#[commit]
#[derive(Accounts)]
pub struct Undelegate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [PLAYER_SEED, payer.key().to_bytes().as_slice()], bump)]
    pub user: Account<'info, Player>,
}

#[account]
pub struct Player {
    pub obstacles_killed: u32,
    pub score: u64,
    pub total_time_played_ms: u64,
    pub movement_count: u32,
}
