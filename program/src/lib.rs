//! Boleta — boletas de acopio que el acopio no puede borrar ni "dar por pagadas" solo.
//!
//! Problema (Santa Cruz, Bolivia, oct. 2026): en Silos Pilcomayo más de 100 productores
//! entregaron más de 6.000 t de soya y no cobraron (CAO, 26/10/2026). El único comprobante
//! que tenía el productor era un papel del propio acopio.
//!
//! Qué hace este programa:
//!   1. El acopio publica sus términos (capacidad, tabla de humedad, tolerancia de impurezas).
//!   2. Cada camión que descarga genera una boleta en la cadena. El descuento por humedad lo
//!      calcula el programa con la tabla pública del INSA (soya), no el operador.
//!   3. Lo que el acopio debe (kg netos sin pagar) es público y no puede pasar su capacidad.
//!   4. El productor puede endosar la boleta (a un banco o a un comprador) como garantía.
//!   5. El pago se cierra en dos pasos: el acopio dice "pagué" y el tenedor confirma.
//!      Hasta que el tenedor confirma, la deuda sigue a la vista de todos.

use anchor_lang::prelude::*;

declare_id!("11111111111111111111111111111111");

/// Un millón de partes: los descuentos se guardan en ppm (1 % = 10.000 ppm).
pub const PPM: u64 = 1_000_000;
/// 1 punto básico de porcentaje (0,01 %) = 100 ppm.
pub const BP_TO_PPM: u64 = 100;
/// 100 % expresado en puntos básicos.
pub const FULL_BP: u64 = 10_000;

pub const MAX_NAME: usize = 32;
pub const MAX_PLATE: usize = 12;

/// Lectura máxima aceptada: 40 % de humedad, 50 % de impurezas. Arriba de eso es un error de tipeo.
pub const MAX_HUMIDITY_BP: u16 = 4_000;
pub const MAX_IMPURITY_BP: u16 = 5_000;
/// Un camión no pesa más de 100 t.
pub const MAX_GROSS_KG: u64 = 100_000;

pub const STATUS_ACTIVE: u8 = 0;
pub const STATUS_PAYMENT_PENDING: u8 = 1;
pub const STATUS_SETTLED: u8 = 2;

#[program]
pub mod boleta {
    use super::*;

    /// El acopio se registra y publica sus términos. Quedan fijos: no hay instrucción para cambiarlos.
    pub fn init_silo(
        ctx: Context<InitSilo>,
        name: String,
        crop: u8,
        capacity_kg: u64,
        humidity_base_bp: u16,
        humidity_tolerance_bp: u16,
        impurity_tolerance_bp: u16,
    ) -> Result<()> {
        require!(!name.is_empty() && name.len() <= MAX_NAME, BoletaError::NameTooLong);
        require!(capacity_kg > 0, BoletaError::InvalidAmount);
        require!(
            humidity_base_bp < humidity_tolerance_bp && humidity_tolerance_bp <= MAX_HUMIDITY_BP,
            BoletaError::InvalidTerms
        );
        require!(impurity_tolerance_bp <= MAX_IMPURITY_BP, BoletaError::InvalidTerms);

        let silo = &mut ctx.accounts.silo;
        silo.authority = ctx.accounts.authority.key();
        silo.name = name;
        silo.crop = crop;
        silo.capacity_kg = capacity_kg;
        silo.humidity_base_bp = humidity_base_bp;
        silo.humidity_tolerance_bp = humidity_tolerance_bp;
        silo.impurity_tolerance_bp = impurity_tolerance_bp;
        silo.receipt_count = 0;
        silo.outstanding_kg = 0;
        silo.total_received_kg = 0;
        silo.total_settled_kg = 0;
        silo.created_at = Clock::get()?.unix_timestamp;

        emit!(SiloCreated {
            silo: silo.key(),
            authority: silo.authority,
            capacity_kg,
        });
        Ok(())
    }

    /// Romaneo de un camión: el acopio carga peso bruto y lecturas de laboratorio,
    /// el programa calcula el descuento y el neto, y emite la boleta a nombre del productor.
    pub fn issue_receipt(
        ctx: Context<IssueReceipt>,
        producer: Pubkey,
        gross_kg: u64,
        humidity_bp: u16,
        impurity_bp: u16,
        plate: String,
    ) -> Result<()> {
        require!(plate.len() <= MAX_PLATE, BoletaError::PlateTooLong);
        require!(gross_kg > 0 && gross_kg <= MAX_GROSS_KG, BoletaError::InvalidAmount);
        require!(
            humidity_bp <= MAX_HUMIDITY_BP && impurity_bp <= MAX_IMPURITY_BP,
            BoletaError::InvalidReading
        );

        let silo = &mut ctx.accounts.silo;
        let (humidity_ppm, impurity_ppm) = discounts_ppm(
            humidity_bp,
            impurity_bp,
            silo.humidity_base_bp,
            silo.humidity_tolerance_bp,
            silo.impurity_tolerance_bp,
        );
        let net_kg = net_weight(gross_kg, humidity_ppm, impurity_ppm);

        let new_outstanding = silo
            .outstanding_kg
            .checked_add(net_kg)
            .ok_or(BoletaError::Overflow)?;
        // Prueba de existencias: el acopio no puede deber más grano del que le cabe.
        require!(new_outstanding <= silo.capacity_kg, BoletaError::OverCapacity);

        let now = Clock::get()?.unix_timestamp;
        let receipt = &mut ctx.accounts.receipt;
        receipt.silo = silo.key();
        receipt.number = silo.receipt_count;
        receipt.producer = producer;
        receipt.holder = producer;
        receipt.crop = silo.crop;
        receipt.status = STATUS_ACTIVE;
        receipt.gross_kg = gross_kg;
        receipt.humidity_bp = humidity_bp;
        receipt.impurity_bp = impurity_bp;
        receipt.humidity_discount_ppm = humidity_ppm as u32;
        receipt.impurity_discount_ppm = impurity_ppm as u32;
        receipt.net_kg = net_kg;
        receipt.plate = plate;
        receipt.issued_at = now;
        receipt.paid_bs_cents = 0;
        receipt.paid_at = 0;
        receipt.settled_at = 0;
        receipt.transfers = 0;

        silo.receipt_count = silo.receipt_count.checked_add(1).ok_or(BoletaError::Overflow)?;
        silo.outstanding_kg = new_outstanding;
        silo.total_received_kg = silo
            .total_received_kg
            .checked_add(net_kg)
            .ok_or(BoletaError::Overflow)?;

        emit!(ReceiptIssued {
            silo: silo.key(),
            receipt: receipt.key(),
            number: receipt.number,
            producer,
            gross_kg,
            net_kg,
        });
        Ok(())
    }

    /// Endoso: el tenedor pasa la boleta a otro (un banco que presta contra ella, un comprador).
    pub fn transfer_receipt(ctx: Context<HolderAction>, new_holder: Pubkey) -> Result<()> {
        let receipt = &mut ctx.accounts.receipt;
        require!(receipt.status == STATUS_ACTIVE, BoletaError::NotActive);
        require!(new_holder != receipt.holder, BoletaError::SameHolder);
        let from = receipt.holder;
        receipt.holder = new_holder;
        receipt.transfers = receipt.transfers.checked_add(1).ok_or(BoletaError::Overflow)?;
        emit!(ReceiptTransferred {
            receipt: receipt.key(),
            from,
            to: new_holder,
        });
        Ok(())
    }

    /// Paso 1 del pago: el acopio declara cuánto pagó. No borra la deuda todavía.
    pub fn mark_paid(ctx: Context<MarkPaid>, paid_bs_cents: u64) -> Result<()> {
        require!(paid_bs_cents > 0, BoletaError::InvalidAmount);
        let receipt = &mut ctx.accounts.receipt;
        require!(receipt.status == STATUS_ACTIVE, BoletaError::NotActive);
        receipt.status = STATUS_PAYMENT_PENDING;
        receipt.paid_bs_cents = paid_bs_cents;
        receipt.paid_at = Clock::get()?.unix_timestamp;
        emit!(PaymentMarked {
            receipt: receipt.key(),
            paid_bs_cents,
        });
        Ok(())
    }

    /// Paso 2 del pago: el tenedor confirma que recibió la plata. Recién ahí baja la deuda pública.
    pub fn confirm_payment(ctx: Context<ConfirmPayment>) -> Result<()> {
        let receipt = &mut ctx.accounts.receipt;
        require!(receipt.status == STATUS_PAYMENT_PENDING, BoletaError::NotPending);
        let silo = &mut ctx.accounts.silo;
        silo.outstanding_kg = silo
            .outstanding_kg
            .checked_sub(receipt.net_kg)
            .ok_or(BoletaError::Overflow)?;
        silo.total_settled_kg = silo
            .total_settled_kg
            .checked_add(receipt.net_kg)
            .ok_or(BoletaError::Overflow)?;
        receipt.status = STATUS_SETTLED;
        receipt.settled_at = Clock::get()?.unix_timestamp;
        emit!(PaymentConfirmed {
            receipt: receipt.key(),
            net_kg: receipt.net_kg,
        });
        Ok(())
    }

    /// El tenedor dice "no me pagaron eso": la boleta vuelve a activa y la deuda sigue visible.
    pub fn reject_payment(ctx: Context<HolderAction>) -> Result<()> {
        let receipt = &mut ctx.accounts.receipt;
        require!(receipt.status == STATUS_PAYMENT_PENDING, BoletaError::NotPending);
        receipt.status = STATUS_ACTIVE;
        let rejected_bs_cents = receipt.paid_bs_cents;
        receipt.paid_bs_cents = 0;
        receipt.paid_at = 0;
        emit!(PaymentRejected {
            receipt: receipt.key(),
            rejected_bs_cents,
        });
        Ok(())
    }
}

/// Descuentos en ppm.
/// Humedad: fórmula de secado (H − base) / (100 − base), que reproduce la tabla del INSA para
/// soya (base 13,0 %, sin descuento hasta 13,5 %): 13,6 % → 0,69 % · 14 % → 1,15 % · 25 % → 13,79 %.
/// Impurezas: 1 a 1 por encima de la tolerancia que publicó el acopio.
pub fn discounts_ppm(
    humidity_bp: u16,
    impurity_bp: u16,
    humidity_base_bp: u16,
    humidity_tolerance_bp: u16,
    impurity_tolerance_bp: u16,
) -> (u64, u64) {
    let h = humidity_bp as u64;
    let base = humidity_base_bp as u64;
    let humidity_ppm = if h <= humidity_tolerance_bp as u64 {
        0
    } else {
        (h - base) * PPM / (FULL_BP - base)
    };
    let i = impurity_bp as u64;
    let tol = impurity_tolerance_bp as u64;
    let impurity_ppm = if i <= tol { 0 } else { (i - tol) * BP_TO_PPM };
    (humidity_ppm, impurity_ppm)
}

/// Peso neto: se aplican los dos descuentos sobre el bruto. Nunca baja de cero.
pub fn net_weight(gross_kg: u64, humidity_ppm: u64, impurity_ppm: u64) -> u64 {
    let total = (humidity_ppm + impurity_ppm).min(PPM);
    ((gross_kg as u128) * ((PPM - total) as u128) / (PPM as u128)) as u64
}

// ───────────────────────────── Cuentas ─────────────────────────────

#[derive(Accounts)]
pub struct InitSilo<'info> {
    #[account(
        init,
        payer = authority,
        space = Silo::SPACE,
        seeds = [b"silo", authority.key().as_ref()],
        bump
    )]
    pub silo: Account<'info, Silo>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct IssueReceipt<'info> {
    #[account(
        mut,
        seeds = [b"silo", authority.key().as_ref()],
        bump,
        has_one = authority
    )]
    pub silo: Account<'info, Silo>,
    #[account(
        init,
        payer = authority,
        space = Receipt::SPACE,
        seeds = [b"receipt", silo.key().as_ref(), &silo.receipt_count.to_le_bytes()],
        bump
    )]
    pub receipt: Account<'info, Receipt>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct HolderAction<'info> {
    #[account(mut, has_one = holder)]
    pub receipt: Account<'info, Receipt>,
    pub holder: Signer<'info>,
}

#[derive(Accounts)]
pub struct MarkPaid<'info> {
    #[account(
        seeds = [b"silo", authority.key().as_ref()],
        bump,
        has_one = authority
    )]
    pub silo: Account<'info, Silo>,
    #[account(mut, has_one = silo)]
    pub receipt: Account<'info, Receipt>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct ConfirmPayment<'info> {
    #[account(mut)]
    pub silo: Account<'info, Silo>,
    #[account(mut, has_one = silo, has_one = holder)]
    pub receipt: Account<'info, Receipt>,
    pub holder: Signer<'info>,
}

// ───────────────────────────── Estado ─────────────────────────────

#[account]
pub struct Silo {
    pub authority: Pubkey,
    pub name: String,
    pub crop: u8,
    pub capacity_kg: u64,
    pub humidity_base_bp: u16,
    pub humidity_tolerance_bp: u16,
    pub impurity_tolerance_bp: u16,
    pub receipt_count: u64,
    pub outstanding_kg: u64,
    pub total_received_kg: u64,
    pub total_settled_kg: u64,
    pub created_at: i64,
}

impl Silo {
    pub const SPACE: usize = 8 // discriminador
        + 32 // authority
        + 4 + MAX_NAME // name
        + 1 // crop
        + 8 // capacity_kg
        + 2 + 2 + 2 // términos
        + 8 // receipt_count
        + 8 // outstanding_kg
        + 8 // total_received_kg
        + 8 // total_settled_kg
        + 8; // created_at
}

#[account]
pub struct Receipt {
    pub silo: Pubkey,
    pub number: u64,
    pub producer: Pubkey,
    pub holder: Pubkey,
    pub crop: u8,
    pub status: u8,
    pub gross_kg: u64,
    pub humidity_bp: u16,
    pub impurity_bp: u16,
    pub humidity_discount_ppm: u32,
    pub impurity_discount_ppm: u32,
    pub net_kg: u64,
    pub plate: String,
    pub issued_at: i64,
    pub paid_bs_cents: u64,
    pub paid_at: i64,
    pub settled_at: i64,
    pub transfers: u16,
}

impl Receipt {
    pub const SPACE: usize = 8 // discriminador
        + 32 // silo
        + 8 // number
        + 32 // producer
        + 32 // holder
        + 1 // crop
        + 1 // status
        + 8 // gross_kg
        + 2 + 2 // lecturas
        + 4 + 4 // descuentos
        + 8 // net_kg
        + 4 + MAX_PLATE // plate
        + 8 // issued_at
        + 8 // paid_bs_cents
        + 8 // paid_at
        + 8 // settled_at
        + 2; // transfers
}

// ───────────────────────────── Eventos ─────────────────────────────

#[event]
pub struct SiloCreated {
    pub silo: Pubkey,
    pub authority: Pubkey,
    pub capacity_kg: u64,
}

#[event]
pub struct ReceiptIssued {
    pub silo: Pubkey,
    pub receipt: Pubkey,
    pub number: u64,
    pub producer: Pubkey,
    pub gross_kg: u64,
    pub net_kg: u64,
}

#[event]
pub struct ReceiptTransferred {
    pub receipt: Pubkey,
    pub from: Pubkey,
    pub to: Pubkey,
}

#[event]
pub struct PaymentMarked {
    pub receipt: Pubkey,
    pub paid_bs_cents: u64,
}

#[event]
pub struct PaymentConfirmed {
    pub receipt: Pubkey,
    pub net_kg: u64,
}

#[event]
pub struct PaymentRejected {
    pub receipt: Pubkey,
    pub rejected_bs_cents: u64,
}

// ───────────────────────────── Errores ─────────────────────────────

#[error_code]
pub enum BoletaError {
    #[msg("El nombre del acopio tiene entre 1 y 32 caracteres")]
    NameTooLong,
    #[msg("La placa tiene como máximo 12 caracteres")]
    PlateTooLong,
    #[msg("Cantidad inválida")]
    InvalidAmount,
    #[msg("Términos del acopio inválidos")]
    InvalidTerms,
    #[msg("Lectura de laboratorio fuera de rango")]
    InvalidReading,
    #[msg("El acopio no puede deber más grano del que le cabe")]
    OverCapacity,
    #[msg("La boleta no está activa")]
    NotActive,
    #[msg("La boleta no tiene un pago pendiente de confirmar")]
    NotPending,
    #[msg("La boleta ya es de esa cuenta")]
    SameHolder,
    #[msg("Desbordamiento aritmético")]
    Overflow,
}
