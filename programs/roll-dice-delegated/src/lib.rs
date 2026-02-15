use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::commit_and_undelegate_accounts;

declare_id!("DL3wz7fqLe1Dx8X1CHensGFs2qVKkr4F2FzC6UVf8MVw");

pub const PLAYER_SEED: &[u8] = b"gamesess";

#[ephemeral]
#[program]
pub mod random_dice_delegated {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        msg!("Initializing game session: {:?}", ctx.accounts.player.key());
        let player = &mut ctx.accounts.player;
        player.obstacles_killed = 0;
        player.score = 0;
        player.total_time_played_ms = 0;
        player.movements_count = 0;
        Ok(())
    }

    /// Record an obstacle kill - sync after each kill
    pub fn record_kill(ctx: Context<RecordKill>, score_delta: u32) -> Result<()> {
        let player = &mut ctx.accounts.player;
        player.obstacles_killed = player.obstacles_killed.saturating_add(1);
        player.score = player.score.saturating_add(score_delta);
        msg!(
            "Kill recorded. Total: {}, Score: {}",
            player.obstacles_killed,
            player.score
        );
        Ok(())
    }

    /// End game session - sync total time and movements at game over
    pub fn end_session(
        ctx: Context<EndSession>,
        total_time_ms: u64,
        movements_count: u32,
    ) -> Result<()> {
        let player = &mut ctx.accounts.player;
        player.total_time_played_ms = total_time_ms;
        player.movements_count = movements_count;
        msg!(
            "Session ended. Time: {}ms, Movements: {}",
            player.total_time_played_ms,
            player.movements_count
        );
        Ok(())
    }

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
        space = 8 + 4 + 4 + 8 + 4,
        seeds = [PLAYER_SEED, payer.key().to_bytes().as_slice()],
        bump
    )]
    pub player: Account<'info, Player>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordKill<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [PLAYER_SEED, payer.key().to_bytes().as_slice()],
        bump
    )]
    pub player: Account<'info, Player>,
}

#[derive(Accounts)]
pub struct EndSession<'info> {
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
    pub score: u32,
    pub total_time_played_ms: u64,
    pub movements_count: u32,
}
