import { dataSource } from '../../app-data-source';
import { Contract } from '../models/contract.entity';
import { Lead } from '../models/lead.entity';
import { User } from '../models/user.entity';
import { Liquidation } from '../models/liquidation.entity';
import { Customer } from '../models/customer.entity';
import { Roles } from '../enums/roles.enum';
import { Between, Not, In, And, MoreThanOrEqual, LessThan, SelectQueryBuilder } from 'typeorm';

/**
 * Objetivo mensual de contratos por agente/colaborador.
 * Todas las comparaciones se hacen contra los contratos del mes en curso.
 */
export const OBJETIVO_MENSUAL_AGENTE = 50;
/** Objetivo semanal derivado del mensual (≈ 4 semanas por mes). */
export const OBJETIVO_SEMANAL_AGENTE = Math.round(OBJETIVO_MENSUAL_AGENTE / 4);

/**
 * Alcance de datos del dashboard.
 * - userIds === null → sin restricción (admin / agente, comportamiento global).
 * - userIds = [..] → sólo datos (contratos, liquidaciones, usuarios) de esos usuarios.
 */
export type DashboardScope = { userIds: number[] | null };
export const GLOBAL_SCOPE: DashboardScope = { userIds: null };

/**
 * Rango [start, end) de un mes. `end` es el primer día del mes siguiente a las 00:00,
 * por lo que hay que filtrar con `>= start AND < end` para incluir todo el último día.
 * Acepta monthIndex fuera de 0..11 (p.ej. -1 = diciembre del año anterior).
 */
export function monthRange(year: number, monthIndex: number): { start: Date; end: Date } {
  return {
    start: new Date(year, monthIndex, 1),
    end: new Date(year, monthIndex + 1, 1),
  };
}

/** Operador TypeORM para un rango semiabierto [start, end). */
export function dateRange(start: Date, end: Date) {
  return And(MoreThanOrEqual(start), LessThan(end));
}

/** Operador TypeORM para todo un mes [día 1 00:00, día 1 del mes siguiente 00:00). */
export function monthFilter(year: number, monthIndex: number) {
  const { start, end } = monthRange(year, monthIndex);
  return dateRange(start, end);
}

/** Suma un día (para convertir una fecha final inclusiva en un límite exclusivo). */
function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export class DashboardService {
  private contractRepository = dataSource.getRepository(Contract);
  private leadRepository = dataSource.getRepository(Lead);
  private userRepository = dataSource.getRepository(User);
  private liquidationRepository = dataSource.getRepository(Liquidation);
  private customerRepository = dataSource.getRepository(Customer);

  // ===== Helpers de alcance (scope) =====

  /** Filtro `userId IN (...)` para find() de Contract / Liquidation. Vacío si no hay scope. */
  private ownerWhere(scope: DashboardScope): { userId?: any } {
    return scope.userIds ? { userId: In(scope.userIds) } : {};
  }

  /** Filtro `id IN (...)` para find() de User. Vacío si no hay scope. */
  private userWhere(scope: DashboardScope): { id?: any } {
    return scope.userIds ? { id: In(scope.userIds) } : {};
  }

  /** Añade `alias.userId IN (...)` a un QueryBuilder si hay scope. */
  private applyScope<T>(qb: SelectQueryBuilder<T>, alias: string, scope: DashboardScope): SelectQueryBuilder<T> {
    if (scope.userIds) {
      qb.andWhere(`${alias}.userId IN (:...scopeUserIds)`, { scopeUserIds: scope.userIds });
    }
    return qb;
  }

  async getGeneralStats(userId?: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener todos los usuarios (colaboradores y agentes, excluyendo admins)
      const allUsers = await this.userRepository.find({
        where: {
          role: In([Roles.Agente, Roles.Colaborador]),
          ...this.userWhere(scope)
        }
      });

      // Calcular rango del mes actual [inicio, inicio del mes siguiente)
      const currentDate = new Date();
      const monthOfStats = monthFilter(currentDate.getFullYear(), currentDate.getMonth());

      // Inicializar contadores globales
      let totalColaboradoresAgentes = allUsers.length;
      let totalContratosMes = 0;
      let totalComisionesMes = 0;
      let totalClientesUnicos = 0;

      // Calcular contratos y comisiones totales del mes para todos los usuarios
      const contractosMes = await this.contractRepository.find({
        where: {
          createdAt: monthOfStats,
          ...this.ownerWhere(scope)
        },
        relations: ['user']
      });

      totalContratosMes = contractosMes.length;

      // Calcular comisiones del mes (suma de todas las liquidaciones del mes)
      const monthlyLiquidations = await this.liquidationRepository.find({
        where: {
          createdAt: monthOfStats,
          ...this.ownerWhere(scope)
        },
        relations: ['liquidationContracts']
      });

      totalComisionesMes = monthlyLiquidations.reduce((sum, liq) => {
        const liquidationTotal = liq.liquidationContracts?.reduce((total, lc) => {
          return total + (Number(lc.overrideCommission) || 0);
        }, 0) || 0;
        return sum + liquidationTotal;
      }, 0);

      // Calcular clientes únicos totales (de todos los usuarios)
      const uniqueCustomersQb = this.contractRepository
        .createQueryBuilder('contract')
        .select('COUNT(DISTINCT contract.customerId)', 'count');
      const uniqueCustomers = await this.applyScope(uniqueCustomersQb, 'contract', scope).getRawOne();

      totalClientesUnicos = Number(uniqueCustomers.count || 0);

      return {
        totalColaboradoresAgentes: totalColaboradoresAgentes,
        totalContratosMes: totalContratosMes,
        totalComisionesMes: totalComisionesMes,
        totalClientes: totalClientesUnicos,
        // Mantener compatibilidad con código existente
        totalLeads: 0, // Deprecated - no se usa en estadísticas generales
        totalContratos: totalContratosMes,
        ingresosMes: totalComisionesMes
      };
    } catch (error) {
      console.error('Error in getGeneralStats:', error);
      throw error;
    }
  }

  async getTopAgents(limit: number = 5, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener solo Agentes
      const agents = await this.userRepository.find({
        where: {
          role: Roles.Agente,
          ...this.userWhere(scope)
        },
        relations: ['contracts']
      });

      const agentsWithStats = await Promise.all(agents.map(async (agent) => {
        const contractCount = await this.contractRepository.count({
          where: { user: { id: agent.id } }
        });

        const currentMonth = new Date().getMonth();
        const currentYear = new Date().getFullYear();

        const monthlyContracts = await this.contractRepository.count({
          where: {
            user: { id: agent.id },
            createdAt: monthFilter(currentYear, currentMonth)
          }
        });

        // Calcular contratos del mes anterior para el crecimiento
        const previousMonth = currentMonth === 0 ? 11 : currentMonth - 1;
        const previousYear = currentMonth === 0 ? currentYear - 1 : currentYear;

        const previousMonthContracts = await this.contractRepository.count({
          where: {
            user: { id: agent.id },
            createdAt: monthFilter(previousYear, previousMonth)
          }
        });

        // Calcular crecimiento como porcentaje
        const crecimiento = previousMonthContracts > 0
          ? Math.round(((monthlyContracts - previousMonthContracts) / previousMonthContracts) * 100)
          : (monthlyContracts > 0 ? 100 : 0);

        const objetivo = OBJETIVO_MENSUAL_AGENTE; // Objetivo mensual (contratos del mes en curso)
        const porcentaje = Math.round((monthlyContracts / objetivo) * 100);

        // Calcular comisiones del mes
        const liquidations = await this.liquidationRepository.find({
          where: {
            user: { id: agent.id },
            createdAt: monthFilter(currentYear, currentMonth)
          },
          relations: ['liquidationContracts']
        });

        const comisiones = liquidations.reduce((sum, liq) => {
          const liquidationTotal = liq.liquidationContracts?.reduce((total, lc) => {
            return total + (Number(lc.overrideCommission) || 0);
          }, 0) || 0;
          return sum + liquidationTotal;
        }, 0);

        const fullName = `${agent.name} ${agent.firstSurname} ${agent.secondSurname}`.trim();

        // Determinar color basado en porcentaje de objetivo
        let color = 'red';
        if (porcentaje >= 75) {
          color = 'green';
        } else if (porcentaje >= 50) {
          color = 'yellow';
        }

        return {
          id: agent.id,
          uuid: agent.uuid,
          name: fullName || agent.username,
          email: agent.email,
          role: agent.role,
          avatar: agent.imageUri,
          shift: agent.shift,
          ventas: monthlyContracts,
          objetivo: objetivo,
          porcentaje: porcentaje,
          comisiones: comisiones,
          crecimiento: crecimiento,
          color: color,
          totalContratos: contractCount,
          trend: crecimiento >= 0 ? 'up' : 'down',
          trendValue: Math.abs(crecimiento)
        };
      }));

      // Ordenar por número de contratos del mes (ventas)
      agentsWithStats.sort((a, b) => b.ventas - a.ventas);

      return agentsWithStats.slice(0, limit);
    } catch (error) {
      console.error('Error in getTopAgents:', error);
      throw error;
    }
  }

  async getTopColaboradores(limit: number = 5, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener solo Colaboradores
      const colaboradores = await this.userRepository.find({
        where: {
          role: Roles.Colaborador,
          ...this.userWhere(scope)
        },
        relations: ['contracts']
      });

      const colaboradoresWithStats = await Promise.all(colaboradores.map(async (colaborador) => {
        const contractCount = await this.contractRepository.count({
          where: { user: { id: colaborador.id } }
        });

        const currentMonth = new Date().getMonth();
        const currentYear = new Date().getFullYear();

        const monthlyContracts = await this.contractRepository.count({
          where: {
            user: { id: colaborador.id },
            createdAt: monthFilter(currentYear, currentMonth)
          }
        });

        // Calcular contratos del mes anterior para el crecimiento
        const previousMonth = currentMonth === 0 ? 11 : currentMonth - 1;
        const previousYear = currentMonth === 0 ? currentYear - 1 : currentYear;

        const previousMonthContracts = await this.contractRepository.count({
          where: {
            user: { id: colaborador.id },
            createdAt: monthFilter(previousYear, previousMonth)
          }
        });

        // Calcular crecimiento como porcentaje
        const crecimiento = previousMonthContracts > 0
          ? Math.round(((monthlyContracts - previousMonthContracts) / previousMonthContracts) * 100)
          : (monthlyContracts > 0 ? 100 : 0);

        const objetivo = OBJETIVO_MENSUAL_AGENTE; // Objetivo mensual (contratos del mes en curso)
        const porcentaje = Math.round((monthlyContracts / objetivo) * 100);

        // Calcular comisiones del mes
        const liquidations = await this.liquidationRepository.find({
          where: {
            user: { id: colaborador.id },
            createdAt: monthFilter(currentYear, currentMonth)
          },
          relations: ['liquidationContracts']
        });

        const comisiones = liquidations.reduce((sum, liq) => {
          const liquidationTotal = liq.liquidationContracts?.reduce((total, lc) => {
            return total + (Number(lc.overrideCommission) || 0);
          }, 0) || 0;
          return sum + liquidationTotal;
        }, 0);

        const fullName = `${colaborador.name} ${colaborador.firstSurname} ${colaborador.secondSurname}`.trim();

        // Determinar color basado en porcentaje de objetivo
        let color = 'red';
        if (porcentaje >= 75) {
          color = 'green';
        } else if (porcentaje >= 50) {
          color = 'yellow';
        }

        return {
          id: colaborador.id,
          uuid: colaborador.uuid,
          name: fullName || colaborador.username,
          email: colaborador.email,
          role: colaborador.role,
          avatar: colaborador.imageUri,
          shift: colaborador.shift,
          ventas: monthlyContracts,
          objetivo: objetivo,
          porcentaje: porcentaje,
          comisiones: comisiones,
          crecimiento: crecimiento,
          color: color,
          totalContratos: contractCount,
          trend: crecimiento >= 0 ? 'up' : 'down',
          trendValue: Math.abs(crecimiento)
        };
      }));

      // Ordenar por número de contratos del mes (ventas)
      colaboradoresWithStats.sort((a, b) => b.ventas - a.ventas);

      return colaboradoresWithStats.slice(0, limit);
    } catch (error) {
      console.error('Error in getTopColaboradores:', error);
      throw error;
    }
  }

  async getLeadsByState(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Los leads no tienen un propietario fiable (no hay userId en Lead):
      // para un usuario con alcance restringido no se exponen datos globales.
      if (scope.userIds) {
        return [];
      }

      const states = await this.leadRepository
        .createQueryBuilder('lead')
        .leftJoin('lead.leadState', 'leadState')
        .select('leadState.name', 'state')
        .addSelect('COUNT(lead.id)', 'count')
        .groupBy('leadState.name')
        .getRawMany();

      const totalLeads = states.reduce((sum, state) => sum + Number(state.count), 0);

      return states.map(state => ({
        name: state.state || 'Sin Estado',
        count: Number(state.count),
        percentage: totalLeads > 0 ? Math.round((Number(state.count) / totalLeads) * 100) : 0
      }));
    } catch (error) {
      console.error('Error in getLeadsByState:', error);
      throw error;
    }
  }

  async getMonthlySales(year: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const months = [
        'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
        'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
      ];

      const salesByMonth = await Promise.all(months.map(async (month, index) => {
        const count = await this.contractRepository.count({
          where: {
            createdAt: monthFilter(year, index),
            ...this.ownerWhere(scope)
          }
        });

        return {
          mes: month,
          ventas: count
        };
      }));

      return salesByMonth;
    } catch (error) {
      console.error('Error in getMonthlySales:', error);
      throw error;
    }
  }

  async getUpcomingLiquidations(limit: number = 5, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const { LiquidationStatus } = await import('../models/liquidation.entity');
      
      const liquidations = await this.liquidationRepository.find({
        where: {
          status: Not(LiquidationStatus.PAGADA),
          ...this.ownerWhere(scope)
        },
        relations: ['user', 'liquidationContracts'],
        order: {
          createdAt: 'DESC'
        },
        take: limit
      });

      return liquidations.map(liq => {
        const totalAmount = liq.liquidationContracts?.reduce((total, lc) => {
          return total + (Number(lc.overrideCommission) || 0);
        }, 0) || 0;
        
        return {
          id: liq.id,
          amount: totalAmount,
          status: liq.status || LiquidationStatus.PENDIENTE,
          date: liq.createdAt,
          userName: liq.user?.name || 'N/A',
          customerName: 'N/A' // No direct customer relation
        };
      });
    } catch (error) {
      console.error('Error in getUpcomingLiquidations:', error);
      throw error;
    }
  }

  async getWeeklyActivity(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const agents = await this.userRepository.find({
        where: {
          role: In([Roles.Agente, Roles.Colaborador]),
          ...this.userWhere(scope)
        },
        take: 5
      });

      const weekDays = ['L', 'M', 'X', 'J', 'V'];
      const currentDate = new Date();
      const currentWeek = this.getWeekNumber(currentDate);
      const currentYear = currentDate.getFullYear();

      const weeklyStats = await Promise.all(agents.map(async (agent) => {
        const weeklyData: any = {};
        let totalWeek = 0;

        for (let i = 0; i < 5; i++) {
          const dayDate = this.getDateOfWeek(currentWeek, currentYear, i + 1);
          const nextDay = new Date(dayDate);
          nextDay.setDate(nextDay.getDate() + 1);

          const dayContracts = await this.contractRepository.count({
            where: {
              user: { id: agent.id },
              createdAt: dateRange(dayDate, nextDay)
            }
          });

          weeklyData[weekDays[i]] = dayContracts;
          totalWeek += dayContracts;
        }

        const fullName = `${agent.name} ${agent.firstSurname} ${agent.secondSurname}`.trim();

        return {
          id: agent.id,
          name: fullName || agent.username,
          role: agent.role,
          weekly: weeklyData,
          total: totalWeek
        };
      }));

      return weeklyStats;
    } catch (error) {
      console.error('Error in getWeeklyActivity:', error);
      throw error;
    }
  }

  async getContractsByState(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const statesQb = this.contractRepository
        .createQueryBuilder('contract')
        .leftJoin('contract.contractState', 'contractState')
        .select('contractState.name', 'state')
        .addSelect('COUNT(contract.id)', 'count');
      const states = await this.applyScope(statesQb, 'contract', scope)
        .groupBy('contractState.name')
        .getRawMany();

      const totalContracts = states.reduce((sum, state) => sum + Number(state.count), 0);

      const stateMapping: any = {
        'active': { name: 'Activos', color: 'green' },
        'pending': { name: 'Pendientes', color: 'yellow' },
        'cancelled': { name: 'Cancelados', color: 'red' },
        'processing': { name: 'En proceso', color: 'blue' }
      };

      const processedStates = states.map(state => ({
        name: stateMapping[state.state]?.name || state.state || 'Sin Estado',
        value: Number(state.count),
        percentage: totalContracts > 0 ? Math.round((Number(state.count) / totalContracts) * 100) : 0,
        trend: Math.random() > 0.5 ? 'up' : 'down'
      }));

      return processedStates;
    } catch (error) {
      console.error('Error in getContractsByState:', error);
      throw error;
    }
  }

  async getActivityCalendar(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const weeks = 52;
      const activityData = [];

      for (let i = 0; i < weeks; i++) {
        const weekStart = new Date();
        weekStart.setDate(weekStart.getDate() - (weeks - i) * 7);
        const weekEnd = new Date(weekStart);
        weekEnd.setDate(weekEnd.getDate() + 7);

        const weekActivity = await this.contractRepository.count({
          where: {
            createdAt: dateRange(weekStart, weekEnd),
            ...this.ownerWhere(scope)
          }
        });

        activityData.push({
          week: i + 1,
          value: weekActivity,
          height: Math.min(100, Math.max(20, weekActivity * 5))
        });
      }

      return activityData;
    } catch (error) {
      console.error('Error in getActivityCalendar:', error);
      throw error;
    }
  }

  async getFinancialMetrics(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentDate = new Date();
      const { start: startOfMonth, end: startOfNextMonth } = monthRange(currentDate.getFullYear(), currentDate.getMonth());

      // Calcular ingresos
      const incomeLiquidations = await this.liquidationRepository.find({
        where: {
          createdAt: dateRange(startOfMonth, startOfNextMonth),
          ...this.ownerWhere(scope)
        },
        relations: ['liquidationContracts']
      });

      const totalIncome = incomeLiquidations.reduce((sum, liq) => {
        const liquidationTotal = liq.liquidationContracts?.reduce((total, lc) => {
          return total + Math.abs(Number(lc.overrideCommission) || 0);
        }, 0) || 0;
        return sum + liquidationTotal;
      }, 0);

      // Calcular retiros (contratos cancelados)
      const cancelledContracts = await this.contractRepository.count({
        where: {
          contractStateId: 7, // Assuming 7 is the ID for cancelled state
          updatedAt: dateRange(startOfMonth, startOfNextMonth),
          ...this.ownerWhere(scope)
        }
      });

      const avgContractValue = 100; // Valor promedio estimado
      const totalReturns = cancelledContracts * avgContractValue;

      // Calcular beneficio
      const totalBenefit = totalIncome - totalReturns;

      return {
        ingresos: totalIncome,
        retornos: -totalReturns,
        beneficio: totalBenefit,
        ingresosChange: 15, // Porcentaje de cambio
        retornosChange: -4,
        beneficioChange: 12
      };
    } catch (error) {
      console.error('Error in getFinancialMetrics:', error);
      throw error;
    }
  }

  async getSalesVsTarget(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentYear = new Date().getFullYear();
      const months = ['Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'];
      
      const salesData = await Promise.all(months.map(async (month, index) => {
        const actualMonth = index < 2 ? index + 10 : index - 2;
        const year = index < 2 ? currentYear - 1 : currentYear;
        
        const contracts = await this.contractRepository.find({
          where: {
            createdAt: monthFilter(year, actualMonth),
            ...this.ownerWhere(scope)
          }
        });

        const liquidations = await this.liquidationRepository.find({
          where: {
            createdAt: monthFilter(year, actualMonth),
            ...this.ownerWhere(scope)
          },
          relations: ['liquidationContracts']
        });

        const monthlyIncome = liquidations.reduce((sum, liq) => {
          const liquidationTotal = liq.liquidationContracts?.reduce((total, lc) => {
            return total + Math.abs(Number(lc.overrideCommission) || 0);
          }, 0) || 0;
          return sum + liquidationTotal;
        }, 0);

        const target = 85000 + Math.floor(Math.random() * 10000);
        const beneficio = monthlyIncome * 0.4;
        const retornos = monthlyIncome * 0.1;

        return {
          month,
          target,
          // Con alcance restringido se devuelven sólo valores reales (sin relleno de ejemplo)
          ingresos: scope.userIds ? monthlyIncome : (monthlyIncome || Math.floor(Math.random() * 20000) + 70000),
          beneficio: scope.userIds ? beneficio : (beneficio || Math.floor(Math.random() * 15000) + 40000),
          retornos: scope.userIds ? retornos : (retornos || Math.floor(Math.random() * 5000) + 5000)
        };
      }));

      return salesData;
    } catch (error) {
      console.error('Error in getSalesVsTarget:', error);
      throw error;
    }
  }

  async getHistoricalLiquidations(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const liquidations = await this.liquidationRepository.find({
        where: {
          ...this.ownerWhere(scope)
        },
        relations: ['user', 'liquidationContracts'],
        order: {
          createdAt: 'DESC'
        },
        take: 10
      });

      return liquidations.map(liq => {
        const totalAmount = liq.liquidationContracts?.reduce((total, lc) => {
          return total + Math.abs(Number(lc.overrideCommission) || 0);
        }, 0) || 0;

        return {
          id: liq.id,
          client: liq.user?.name || 'Sin asignar',
          deal: totalAmount,
          date: new Intl.DateTimeFormat('en-US', { 
            year: 'numeric', 
            month: 'short', 
            day: '2-digit' 
          }).format(new Date(liq.createdAt))
        };
      });
    } catch (error) {
      console.error('Error in getHistoricalLiquidations:', error);
      throw error;
    }
  }

  // Funciones auxiliares
  private getWeekNumber(date: Date): number {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  }

  private getDateOfWeek(week: number, year: number, dayOfWeek: number): Date {
    const jan1 = new Date(year, 0, 1);
    const daysToWeek = (week - 1) * 7;
    const result = new Date(jan1);
    result.setDate(jan1.getDate() + daysToWeek);
    
    const dayOfWeekOfJan1 = jan1.getDay() || 7;
    const daysToAdd = dayOfWeek - dayOfWeekOfJan1;
    result.setDate(result.getDate() + daysToAdd);
    
    return result;
  }

  async getFullDashboard(userId?: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const [
        stats,
        topAgentes,
        topColaboradores,
        estadosLeads,
        ventasPorMes,
        proximasLiquidaciones,
        weeklyActivity,
        contractsByState,
        activityCalendar,
        financialMetrics,
        salesVsTarget,
        historicalLiquidations
      ] = await Promise.all([
        this.getGeneralStats(userId, scope),
        this.getTopAgents(5, scope),
        this.getTopColaboradores(5, scope),
        this.getLeadsByState(scope),
        this.getMonthlySales(new Date().getFullYear(), scope),
        this.getUpcomingLiquidations(5, scope),
        this.getWeeklyActivity(scope),
        this.getContractsByState(scope),
        this.getActivityCalendar(scope),
        this.getFinancialMetrics(scope),
        this.getSalesVsTarget(scope),
        this.getHistoricalLiquidations(scope)
      ]);

      return {
        stats,
        topAgentes,
        topColaboradores,
        estadosLeads,
        ventasPorMes,
        proximasLiquidaciones,
        weeklyActivity,
        contractsByState,
        activityCalendar,
        financialMetrics,
        salesVsTarget,
        historicalLiquidations
      };
    } catch (error) {
      console.error('Error in getFullDashboard:', error);
      throw error;
    }
  }

  // ===== SECCIÓN FACTURACIÓN =====

  /** `endDate` es un límite EXCLUSIVO (createdAt < endDate). Por defecto, el mes en curso. */
  async getIngresosPorTarifa(startDate?: Date, endDate?: Date, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentMonth = monthRange(new Date().getFullYear(), new Date().getMonth());
      const start = startDate || currentMonth.start;
      const end = endDate || currentMonth.end;

      const contracts = await this.contractRepository.find({
        where: {
          createdAt: dateRange(start, end),
          payed: true,
          ...this.ownerWhere(scope)
        },
        relations: ['rate', 'company']
      });

      const ingresosTotales = contracts.reduce((sum, contract) => {
        return sum + (Number(contract.rate?.finalPrice) || 0);
      }, 0);

      const gastos = contracts.reduce((sum, contract) => {
        return sum + (Number(contract.rate?.paymentMoney) || 0);
      }, 0);

      const beneficio = ingresosTotales - gastos;

      return {
        ingresos: ingresosTotales,
        gastos: gastos,
        beneficio: beneficio,
        contratos: contracts.length
      };
    } catch (error) {
      console.error('Error in getIngresosPorTarifa:', error);
      throw error;
    }
  }

  /** `endDate` es un límite EXCLUSIVO (createdAt < endDate). Por defecto, el mes en curso. */
  async getCobradoVsPorCobrar(startDate?: Date, endDate?: Date, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentMonth = monthRange(new Date().getFullYear(), new Date().getMonth());
      const start = startDate || currentMonth.start;
      const end = endDate || currentMonth.end;

      const contratosCobrados = await this.contractRepository.count({
        where: {
          createdAt: dateRange(start, end),
          payed: true,
          ...this.ownerWhere(scope)
        }
      });

      const contratosPorCobrar = await this.contractRepository.count({
        where: {
          createdAt: dateRange(start, end),
          payed: false,
          isDraft: false,
          ...this.ownerWhere(scope)
        }
      });

      // Calcular importes
      const cobradosContracts = await this.contractRepository.find({
        where: {
          createdAt: dateRange(start, end),
          payed: true,
          ...this.ownerWhere(scope)
        },
        relations: ['rate']
      });

      const porCobrarContracts = await this.contractRepository.find({
        where: {
          createdAt: dateRange(start, end),
          payed: false,
          isDraft: false,
          ...this.ownerWhere(scope)
        },
        relations: ['rate']
      });

      const importeCobrado = cobradosContracts.reduce((sum, c) => sum + (Number(c.rate?.finalPrice) || 0), 0);
      const importePorCobrar = porCobrarContracts.reduce((sum, c) => sum + (Number(c.rate?.finalPrice) || 0), 0);

      return {
        cobrado: {
          cantidad: contratosCobrados,
          importe: importeCobrado
        },
        porCobrar: {
          cantidad: contratosPorCobrar,
          importe: importePorCobrar
        },
        total: contratosCobrados + contratosPorCobrar
      };
    } catch (error) {
      console.error('Error in getCobradoVsPorCobrar:', error);
      throw error;
    }
  }

  /** `endDate` es un límite EXCLUSIVO (createdAt < endDate). Por defecto, el mes en curso. */
  async getFuentesIngreso(startDate?: Date, endDate?: Date, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentMonth = monthRange(new Date().getFullYear(), new Date().getMonth());
      const start = startDate || currentMonth.start;
      const end = endDate || currentMonth.end;

      const contracts = await this.contractRepository.find({
        where: {
          createdAt: dateRange(start, end),
          payed: true,
          ...this.ownerWhere(scope)
        },
        relations: ['channel', 'rate']
      });

      const fuentesMap = new Map();

      contracts.forEach(contract => {
        const fuente = contract.channel?.name || 'Sin canal';
        const importe = Number(contract.rate?.finalPrice) || 0;

        if (fuentesMap.has(fuente)) {
          const existing = fuentesMap.get(fuente);
          fuentesMap.set(fuente, {
            cantidad: existing.cantidad + 1,
            importe: existing.importe + importe
          });
        } else {
          fuentesMap.set(fuente, {
            cantidad: 1,
            importe: importe
          });
        }
      });

      const fuentes = Array.from(fuentesMap.entries()).map(([name, data]) => ({
        name,
        cantidad: data.cantidad,
        importe: data.importe
      }));

      return fuentes.sort((a, b) => b.importe - a.importe);
    } catch (error) {
      console.error('Error in getFuentesIngreso:', error);
      throw error;
    }
  }

  async getObjetivosVenta(userId?: number) {
    try {
      const currentMonth = new Date().getMonth();
      const currentYear = new Date().getFullYear();

      const whereClause: any = {
        createdAt: monthFilter(currentYear, currentMonth),
        payed: true
      };

      if (userId) {
        whereClause.user = { id: userId };
      }

      const contracts = await this.contractRepository.find({
        where: whereClause,
        relations: ['rate']
      });

      const ventasRealizadas = contracts.reduce((sum, c) => sum + (Number(c.rate?.finalPrice) || 0), 0);
      const puntosRealizados = contracts.length;

      // Objetivo por defecto (puede ser configurable por usuario en el futuro)
      const objetivoEconomico = 100000;
      const objetivoPuntos = OBJETIVO_MENSUAL_AGENTE; // contratos del mes en curso

      const progresoEconomico = Math.min(100, (ventasRealizadas / objetivoEconomico) * 100);
      const progresoPuntos = Math.min(100, (puntosRealizados / objetivoPuntos) * 100);

      return {
        economico: {
          objetivo: objetivoEconomico,
          alcanzado: ventasRealizadas,
          progreso: Math.round(progresoEconomico)
        },
        puntos: {
          objetivo: objetivoPuntos,
          alcanzado: puntosRealizados,
          progreso: Math.round(progresoPuntos)
        }
      };
    } catch (error) {
      console.error('Error in getObjetivosVenta:', error);
      throw error;
    }
  }

  async getIngresosRecurrentes(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const contractsRecurrentes = await this.contractRepository.find({
        where: {
          payed: true,
          isDraft: false,
          ...this.ownerWhere(scope)
        },
        relations: ['rate']
      });

      // Agrupar por mes de creación para predecir ingresos futuros
      const ingresosMap = new Map();

      contractsRecurrentes.forEach(contract => {
        const monthKey = new Date(contract.createdAt).toISOString().slice(0, 7); // YYYY-MM
        const importe = Number(contract.rate?.finalPrice) || 0;

        if (ingresosMap.has(monthKey)) {
          ingresosMap.set(monthKey, ingresosMap.get(monthKey) + importe);
        } else {
          ingresosMap.set(monthKey, importe);
        }
      });

      const ingresos = Array.from(ingresosMap.entries()).map(([month, importe]) => ({
        month,
        importe
      })).sort((a, b) => a.month.localeCompare(b.month));

      // Calcular promedio mensual para predicción
      const promedioMensual = ingresos.reduce((sum, i) => sum + i.importe, 0) / (ingresos.length || 1);

      return {
        historico: ingresos,
        promedioMensual: Math.round(promedioMensual),
        clientesRecurrentes: contractsRecurrentes.length
      };
    } catch (error) {
      console.error('Error in getIngresosRecurrentes:', error);
      throw error;
    }
  }

  // ===== SECCIÓN COLABORADORES Y AGENTES =====

  async getColaboradorStats(userId: number) {
    try {
      const currentMonth = new Date().getMonth();
      const currentYear = new Date().getFullYear();
      const { start: startOfMonth, end: startOfNextMonth } = monthRange(currentYear, currentMonth);

      // Contratos activos
      const contratosActivos = await this.contractRepository.count({
        where: {
          user: { id: userId },
          payed: true,
          isDraft: false
        }
      });

      // Contratos del mes
      const contratosMes = await this.contractRepository.find({
        where: {
          user: { id: userId },
          createdAt: dateRange(startOfMonth, startOfNextMonth)
        },
        relations: ['rate']
      });

      const ingresosMes = contratosMes.reduce((sum, c) => sum + (Number(c.rate?.finalPrice) || 0), 0);
      const puntosMes = contratosMes.length;

      // Predicción de ventas (contratos pendientes de activación)
      const contratosPendientes = await this.contractRepository.find({
        where: {
          user: { id: userId },
          payed: false,
          isDraft: false
        },
        relations: ['rate']
      });

      const prediccionVentas = contratosPendientes.reduce((sum, c) => sum + (Number(c.rate?.finalPrice) || 0), 0);

      // Retrocomisiones totales
      const liquidaciones = await this.liquidationRepository.find({
        where: {
          user: { id: userId }
        },
        relations: ['liquidationContracts']
      });

      const retrocomisiones = liquidaciones.reduce((sum, liq) => {
        const total = liq.liquidationContracts?.reduce((t, lc) => t + (Number(lc.overrideCommission) || 0), 0) || 0;
        return sum + total;
      }, 0);

      // Clientes totales únicos
      const clientesTotales = await this.contractRepository
        .createQueryBuilder('contract')
        .where('contract.userId = :userId', { userId })
        .select('COUNT(DISTINCT contract.customerId)', 'count')
        .getRawOne();

      // Nuevos clientes este mes
      const nuevosClientes = await this.contractRepository
        .createQueryBuilder('contract')
        .where('contract.userId = :userId', { userId })
        .andWhere('contract.createdAt >= :start AND contract.createdAt < :end', { start: startOfMonth, end: startOfNextMonth })
        .select('COUNT(DISTINCT contract.customerId)', 'count')
        .getRawOne();

      // Comisión media diaria
      const diasDelMes = new Date(currentYear, currentMonth + 1, 0).getDate();
      const diasTranscurridos = new Date().getDate();
      const comisionMediaDiaria = diasTranscurridos > 0 ? ingresosMes / diasTranscurridos : 0;

      return {
        contratosActivos,
        ingresos: {
          mes: ingresosMes,
          puntos: puntosMes
        },
        prediccionVentas,
        retrocomisiones,
        clientes: {
          total: Number(clientesTotales.count || 0),
          nuevosMes: Number(nuevosClientes.count || 0)
        },
        comisionMedia: {
          diaria: Math.round(comisionMediaDiaria),
          mensual: Math.round(ingresosMes)
        }
      };
    } catch (error) {
      console.error('Error in getColaboradorStats:', error);
      throw error;
    }
  }

  async getClientesPorTipo(userId: number) {
    try {
      const contracts = await this.contractRepository.find({
        where: {
          user: { id: userId }
        },
        relations: ['company', 'customer']
      });

      const tiposMap = new Map();

      contracts.forEach(contract => {
        const tipo = contract.type || 'Sin tipo';
        if (tiposMap.has(tipo)) {
          tiposMap.set(tipo, tiposMap.get(tipo) + 1);
        } else {
          tiposMap.set(tipo, 1);
        }
      });

      const total = contracts.length;
      const distribucion = Array.from(tiposMap.entries()).map(([tipo, cantidad]) => ({
        tipo,
        cantidad,
        porcentaje: total > 0 ? Math.round((cantidad / total) * 100) : 0
      }));

      // Distribución por compañía
      const companiasMap = new Map();
      contracts.forEach(contract => {
        const compania = contract.company?.name || 'Sin compañía';
        if (companiasMap.has(compania)) {
          companiasMap.set(compania, companiasMap.get(compania) + 1);
        } else {
          companiasMap.set(compania, 1);
        }
      });

      const distribucionCompania = Array.from(companiasMap.entries()).map(([compania, cantidad]) => ({
        compania,
        cantidad,
        porcentaje: total > 0 ? Math.round((cantidad / total) * 100) : 0
      }));

      // Distribución Particulares (B2C) vs Empresas (B2B)
      const { CustomerType } = await import('../models/customer.entity');
      const clientesUnicos = new Map();

      contracts.forEach(contract => {
        if (contract.customer && !clientesUnicos.has(contract.customer.id)) {
          clientesUnicos.set(contract.customer.id, contract.customer);
        }
      });

      let particulares = 0;
      let empresas = 0;

      clientesUnicos.forEach(customer => {
        if (customer.type === CustomerType.B2B) {
          empresas++;
        } else {
          particulares++;
        }
      });

      const totalClientes = clientesUnicos.size;

      const distribucionClientesTipo = {
        particulares: {
          cantidad: particulares,
          porcentaje: totalClientes > 0 ? Math.round((particulares / totalClientes) * 100) : 0
        },
        empresas: {
          cantidad: empresas,
          porcentaje: totalClientes > 0 ? Math.round((empresas / totalClientes) * 100) : 0
        },
        total: totalClientes
      };

      return {
        porTipo: distribucion,
        porCompania: distribucionCompania,
        distribucionClientesTipo,
        total
      };
    } catch (error) {
      console.error('Error in getClientesPorTipo:', error);
      throw error;
    }
  }

  async getTiemposActivacionPorCompania(userId?: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const whereClause: any = {
        payed: true,
        ...this.ownerWhere(scope)
      };

      if (userId) {
        whereClause.user = { id: userId };
      }

      const contracts = await this.contractRepository.find({
        where: whereClause,
        relations: ['company']
      });

      const tiemposMap = new Map();

      contracts.forEach(contract => {
        const compania = contract.company?.name || 'Sin compañía';
        const diasActivacion = Math.floor(
          (new Date(contract.updatedAt).getTime() - new Date(contract.createdAt).getTime()) / (1000 * 60 * 60 * 24)
        );

        if (tiemposMap.has(compania)) {
          const existing = tiemposMap.get(compania);
          tiemposMap.set(compania, {
            total: existing.total + diasActivacion,
            cantidad: existing.cantidad + 1
          });
        } else {
          tiemposMap.set(compania, {
            total: diasActivacion,
            cantidad: 1
          });
        }
      });

      const tiempos = Array.from(tiemposMap.entries()).map(([compania, data]) => ({
        compania,
        promedioDias: Math.round(data.total / data.cantidad),
        contratos: data.cantidad
      }));

      return tiempos.sort((a, b) => a.promedioDias - b.promedioDias);
    } catch (error) {
      console.error('Error in getTiemposActivacionPorCompania:', error);
      throw error;
    }
  }

  async getHistorialComisionesPorUsuario(userId: number, limit: number = 10) {
    try {
      const liquidaciones = await this.liquidationRepository.find({
        where: {
          user: { id: userId }
        },
        relations: ['liquidationContracts', 'liquidationContracts.contract', 'liquidationContracts.contract.customer'],
        order: {
          createdAt: 'DESC'
        },
        take: limit
      });

      return liquidaciones.map(liq => {
        const contratos = liq.liquidationContracts || [];
        const totalComision = contratos.reduce((sum, lc) => sum + (Number(lc.overrideCommission) || 0), 0);

        return {
          id: liq.id,
          fecha: liq.createdAt,
          comision: totalComision,
          contratos: contratos.length,
          estado: liq.status,
          detalles: contratos.map(lc => ({
            cliente: lc.contract?.customer?.name || 'N/A',
            comision: Number(lc.overrideCommission) || 0
          }))
        };
      });
    } catch (error) {
      console.error('Error in getHistorialComisionesPorUsuario:', error);
      throw error;
    }
  }

  async getCumplimientoObjetivo(userId: number) {
    try {
      const currentMonth = new Date().getMonth();
      const currentYear = new Date().getFullYear();

      const contratosMes = await this.contractRepository.count({
        where: {
          user: { id: userId },
          createdAt: monthFilter(currentYear, currentMonth),
          payed: true
        }
      });

      // Mes anterior para comparación
      const mesAnterior = await this.contractRepository.count({
        where: {
          user: { id: userId },
          createdAt: monthFilter(currentYear, currentMonth - 1),
          payed: true
        }
      });

      const objetivo = OBJETIVO_MENSUAL_AGENTE; // Objetivo mensual (contratos del mes en curso)
      const porcentaje = Math.min(100, Math.round((contratosMes / objetivo) * 100));
      const crecimiento = mesAnterior > 0 ? Math.round(((contratosMes - mesAnterior) / mesAnterior) * 100) : 0;

      return {
        contratosMes,
        objetivo,
        porcentaje,
        crecimiento,
        mesAnterior
      };
    } catch (error) {
      console.error('Error in getCumplimientoObjetivo:', error);
      throw error;
    }
  }

  async getHistoricoMensual(userId: number, meses: number = 6) {
    try {
      const currentYear = new Date().getFullYear();
      const currentMonth = new Date().getMonth();

      const historico = [];

      for (let i = meses - 1; i >= 0; i--) {
        const month = currentMonth - i;
        const year = month < 0 ? currentYear - 1 : currentYear;
        const adjustedMonth = month < 0 ? 12 + month : month;

        const contratos = await this.contractRepository.count({
          where: {
            user: { id: userId },
            createdAt: monthFilter(year, adjustedMonth),
            payed: true
          }
        });

        const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

        historico.push({
          mes: monthNames[adjustedMonth],
          year,
          contratos,
          bloqueado: i > 0 // Los meses anteriores al actual están bloqueados
        });
      }

      return historico;
    } catch (error) {
      console.error('Error in getHistoricoMensual:', error);
      throw error;
    }
  }

  async getPosiblesRenovacionesPorAgente(userId: number) {
    try {
      const currentDate = new Date();
      const futureDate = new Date();
      futureDate.setMonth(futureDate.getMonth() + 3); // Próximos 3 meses

      // Obtener contratos que están próximos a expirar
      const contratosProximosAExpirar = await this.contractRepository.find({
        where: {
          user: { id: userId },
          expiresAt: Between(currentDate, futureDate),
          payed: true,
          isDraft: false
        },
        relations: ['customer', 'company', 'rate'],
        order: {
          expiresAt: 'ASC'
        }
      });

      // Agrupar por mes de expiración
      const renovacionesPorMes = new Map();

      contratosProximosAExpirar.forEach(contract => {
        if (contract.expiresAt) {
          const monthKey = new Date(contract.expiresAt).toISOString().slice(0, 7); // YYYY-MM
          if (renovacionesPorMes.has(monthKey)) {
            renovacionesPorMes.set(monthKey, renovacionesPorMes.get(monthKey) + 1);
          } else {
            renovacionesPorMes.set(monthKey, 1);
          }
        }
      });

      const distribucionMensual = Array.from(renovacionesPorMes.entries())
        .map(([mes, cantidad]) => ({
          mes,
          cantidad
        }))
        .sort((a, b) => a.mes.localeCompare(b.mes));

      return {
        total: contratosProximosAExpirar.length,
        contratos: contratosProximosAExpirar.map(c => ({
          id: c.id,
          uuid: c.uuid,
          cliente: c.customer?.name || 'N/A',
          compania: c.company?.name || 'N/A',
          tipo: c.type,
          expira: c.expiresAt,
          diasRestantes: Math.ceil((new Date(c.expiresAt!).getTime() - currentDate.getTime()) / (1000 * 60 * 60 * 24))
        })),
        distribucionMensual
      };
    } catch (error) {
      console.error('Error in getPosiblesRenovacionesPorAgente:', error);
      throw error;
    }
  }

  // ===== MÉTODOS PARA ESTADÍSTICAS GENERALES (TODOS LOS AGENTES) =====

  /**
   * Obtiene estadísticas de contratos por compañía agrupados por tipo (Luz, Gas, Telefonía)
   * para todos los agentes
   */
  async getContratosGeneralesPorCompania(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener todos los agentes (o sólo los del alcance)
      const agentes = await this.userRepository.find({
        where: {
          role: Roles.Agente,
          ...this.userWhere(scope)
        }
      });

      // Obtener todos los contratos de agentes con sus compañías
      const contracts = await this.contractRepository.find({
        where: {
          user: { id: In(agentes.map(a => a.id)) },
          payed: true,
          isDraft: false
        },
        relations: ['company']
      });

      // Agrupar por compañía y tipo
      const companiesMap = new Map();

      contracts.forEach(contract => {
        if (contract.company) {
          // Usar contract.type en lugar de company.type ya que ahora
          // las compañías pueden tener tarifas de múltiples tipos
          const key = `${contract.company.name}_${contract.type}`;
          if (companiesMap.has(key)) {
            const existing = companiesMap.get(key);
            existing.cantidad += 1;
          } else {
            companiesMap.set(key, {
              nombre: contract.company.name,
              tipo: contract.type,
              cantidad: 1
            });
          }
        }
      });

      // Convertir a array y agrupar por tipo
      const companiesList = Array.from(companiesMap.values());

      // Agrupar por tipo
      let luz = companiesList
        .filter(c => c.tipo === 'Luz')
        .sort((a, b) => b.cantidad - a.cantidad);

      let gas = companiesList
        .filter(c => c.tipo === 'Gas')
        .sort((a, b) => b.cantidad - a.cantidad);

      let telefonia = companiesList
        .filter(c => c.tipo === 'Telefonía')
        .sort((a, b) => b.cantidad - a.cantidad);

      // Con alcance restringido no se rellenan datos de ejemplo
      if (scope.userIds) {
        return { luz, gas, telefonia, total: contracts.length };
      }

      // Si no hay datos, usar datos de ejemplo
      if (luz.length === 0) {
        luz = [
          { nombre: 'Endesa', tipo: 'Luz', cantidad: 2500 },
          { nombre: 'Naturgy', tipo: 'Luz', cantidad: 2200 },
          { nombre: 'Iberdrola', tipo: 'Luz', cantidad: 1800 },
          { nombre: 'Repsol', tipo: 'Luz', cantidad: 1500 },
          { nombre: 'Gana', tipo: 'Luz', cantidad: 1400 },
          { nombre: 'Total', tipo: 'Luz', cantidad: 1200 },
          { nombre: 'Plenitude', tipo: 'Luz', cantidad: 900 }
        ];
      }

      if (gas.length === 0) {
        gas = [
          { nombre: 'Naturgy', tipo: 'Gas', cantidad: 2000 },
          { nombre: 'Endesa', tipo: 'Gas', cantidad: 1800 },
          { nombre: 'Iberdrola', tipo: 'Gas', cantidad: 1600 },
          { nombre: 'Repsol', tipo: 'Gas', cantidad: 1300 },
          { nombre: 'Total', tipo: 'Gas', cantidad: 1000 }
        ];
      }

      if (telefonia.length === 0) {
        telefonia = [
          { nombre: 'Movistar', tipo: 'Telefonía', cantidad: 1800 },
          { nombre: 'Vodafone', tipo: 'Telefonía', cantidad: 1600 },
          { nombre: 'Orange', tipo: 'Telefonía', cantidad: 1400 },
          { nombre: 'MásMóvil', tipo: 'Telefonía', cantidad: 1200 },
          { nombre: 'Yoigo', tipo: 'Telefonía', cantidad: 800 }
        ];
      }

      return {
        luz,
        gas,
        telefonia,
        total: contracts.length > 0 ? contracts.length : 15000
      };
    } catch (error) {
      console.error('Error in getContratosGeneralesPorCompania:', error);
      throw error;
    }
  }

  /**
   * Obtiene la distribución general de clientes Particulares vs Empresas
   * para todos los agentes
   */
  async getDistribucionClientesGeneralAgentes(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener todos los agentes (o sólo los del alcance)
      const agentes = await this.userRepository.find({
        where: {
          role: Roles.Agente,
          ...this.userWhere(scope)
        }
      });

      // Obtener todos los contratos de todos los agentes
      const contracts = await this.contractRepository.find({
        where: {
          user: { id: In(agentes.map(a => a.id)) }
        },
        relations: ['customer']
      });

      const { CustomerType } = await import('../models/customer.entity');
      const clientesUnicos = new Map();

      contracts.forEach(contract => {
        if (contract.customer && !clientesUnicos.has(contract.customer.id)) {
          clientesUnicos.set(contract.customer.id, contract.customer);
        }
      });

      let particulares = 0;
      let empresas = 0;

      clientesUnicos.forEach(customer => {
        if (customer.type === CustomerType.B2B) {
          empresas++;
        } else {
          particulares++;
        }
      });

      const totalClientes = clientesUnicos.size;

      return {
        particulares: {
          cantidad: particulares,
          porcentaje: totalClientes > 0 ? Math.round((particulares / totalClientes) * 100) : 0
        },
        empresas: {
          cantidad: empresas,
          porcentaje: totalClientes > 0 ? Math.round((empresas / totalClientes) * 100) : 0
        },
        total: totalClientes
      };
    } catch (error) {
      console.error('Error in getDistribucionClientesGeneralAgentes:', error);
      throw error;
    }
  }

  /**
   * Obtiene la distribución general de clientes Particulares vs Empresas
   * para todos los colaboradores
   */
  async getDistribucionClientesGeneralColaboradores(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      // Obtener todos los colaboradores (o sólo los del alcance)
      const colaboradores = await this.userRepository.find({
        where: {
          role: Roles.Colaborador,
          ...this.userWhere(scope)
        }
      });

      // Obtener todos los contratos de todos los colaboradores
      const contracts = await this.contractRepository.find({
        where: {
          user: { id: In(colaboradores.map(c => c.id)) }
        },
        relations: ['customer']
      });

      const { CustomerType } = await import('../models/customer.entity');
      const clientesUnicos = new Map();

      contracts.forEach(contract => {
        if (contract.customer && !clientesUnicos.has(contract.customer.id)) {
          clientesUnicos.set(contract.customer.id, contract.customer);
        }
      });

      let particulares = 0;
      let empresas = 0;

      clientesUnicos.forEach(customer => {
        if (customer.type === CustomerType.B2B) {
          empresas++;
        } else {
          particulares++;
        }
      });

      const totalClientes = clientesUnicos.size;

      return {
        particulares: {
          cantidad: particulares,
          porcentaje: totalClientes > 0 ? Math.round((particulares / totalClientes) * 100) : 0
        },
        empresas: {
          cantidad: empresas,
          porcentaje: totalClientes > 0 ? Math.round((empresas / totalClientes) * 100) : 0
        },
        total: totalClientes
      };
    } catch (error) {
      console.error('Error in getDistribucionClientesGeneralColaboradores:', error);
      throw error;
    }
  }

  /**
   * Obtiene métricas agregadas (promedio) de todos los agentes
   */
  async getMetricasAgregadasAgentes(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const agentes = await this.userRepository.find({
        where: { role: Roles.Agente, ...this.userWhere(scope) }
      });

      if (agentes.length === 0) {
        return {
          cumplimientoObjetivo: { porcentaje: 0, ventas: 0, objetivo: 0 },
          historicoMensual: [],
          historicoComisiones: [],
          mediaMensual: { value: 0, data: [] },
          conversion: { percentage: 0, data: [] },
          comisionMedia: { value: 0, data: [] },
          totalAgentes: 0,
          contratosAgregados: { confirmados: 0, activos: 0, porActivarse: 0, retiros: 0, cancelados: 0 },
          tiemposActivacion: []
        };
      }

      // Obtener cumplimiento de objetivo: contratos del mes en curso vs objetivo mensual
      let totalVentas = 0;
      const objetivoPorAgente = OBJETIVO_MENSUAL_AGENTE;
      const now = new Date();

      for (const agente of agentes) {
        const contracts = await this.contractRepository.count({
          where: {
            user: { id: agente.id },
            createdAt: monthFilter(now.getFullYear(), now.getMonth()),
            payed: true,
            isDraft: false
          }
        });
        totalVentas += contracts;
      }

      const totalObjetivo = agentes.length * objetivoPorAgente;
      const porcentajeCumplimiento = totalObjetivo > 0
        ? Math.round((totalVentas / totalObjetivo) * 100)
        : 0;

      // Histórico mensual agregado
      const currentYear = new Date().getFullYear();
      const currentMonth = new Date().getMonth();
      const historico = [];
      const historicoComisiones = [];

      // Obtener contratos activos total
      const contratosActivos = await this.contractRepository.count({
        where: {
          user: { id: In(agentes.map(a => a.id)) },
          payed: true,
          isDraft: false
        }
      });

      // Obtener contratos por activar
      const contratosPorActivar = await this.contractRepository.count({
        where: {
          user: { id: In(agentes.map(a => a.id)) },
          payed: false,
          isDraft: false
        }
      });

      for (let i = 5; i >= 0; i--) {
        const month = currentMonth - i;
        const year = month < 0 ? currentYear - 1 : currentYear;
        const adjustedMonth = month < 0 ? 12 + month : month;

        const contratos = await this.contractRepository.count({
          where: {
            user: { id: In(agentes.map(a => a.id)) },
            createdAt: monthFilter(year, adjustedMonth),
            payed: true
          }
        });

        // Obtener comisiones del mes
        const liquidations = await this.liquidationRepository.find({
          where: {
            user: { id: In(agentes.map(a => a.id)) },
            createdAt: monthFilter(year, adjustedMonth)
          },
          relations: ['liquidationContracts']
        });

        const comisionMes = liquidations.reduce((sum, liq) => {
          const total = liq.liquidationContracts?.reduce((t, lc) => t + (Number(lc.overrideCommission) || 0), 0) || 0;
          return sum + total;
        }, 0);

        const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
        historico.push({
          mes: monthNames[adjustedMonth],
          year,
          contratos: Math.round(contratos / agentes.length), // Promedio por agente
          comision: comisionMes
        });

        historicoComisiones.push({
          mes: monthNames[adjustedMonth],
          comision: comisionMes,
          contratos: contratos,
          ventasObjetivo: `${contratos}/${agentes.length * OBJETIVO_MENSUAL_AGENTE}`
        });
      }

      // Calcular media mensual (comisión diaria promedio)
      const comisionMesActual = historico[historico.length - 1]?.comision || 0;
      const diasMes = new Date(currentYear, currentMonth + 1, 0).getDate();
      const mediaDiaria = comisionMesActual / diasMes;

      // Calcular % conversión (historico.contratos ya es el promedio por agente)
      const contratosUltimoMes = historico[historico.length - 1]?.contratos || 0;
      const porcentajeConversion = Math.round((contratosUltimoMes / OBJETIVO_MENSUAL_AGENTE) * 100);

      // Obtener tiempos de activación agregados (de los agentes en alcance)
      const tiemposActivacion = await this.getTiemposActivacionPorCompania(
        undefined,
        scope.userIds ? { userIds: agentes.map(a => a.id) } : GLOBAL_SCOPE
      );

      return {
        cumplimientoObjetivo: {
          porcentaje: porcentajeCumplimiento,
          ventas: totalVentas,
          objetivo: totalObjetivo
        },
        historicoMensual: historico,
        historicoComisiones: historicoComisiones,
        mediaMensual: {
          value: Math.round(mediaDiaria),
          data: historico.map(h => ({
            month: h.mes,
            value: Math.round(h.comision / diasMes)
          }))
        },
        conversion: {
          percentage: porcentajeConversion,
          data: historico.map(h => ({
            month: h.mes,
            value: Math.round((h.contratos / OBJETIVO_MENSUAL_AGENTE) * 100)
          }))
        },
        comisionMedia: {
          value: Math.round(comisionMesActual),
          data: historico.map(h => ({
            month: h.mes,
            value: Math.round(h.comision)
          }))
        },
        totalAgentes: agentes.length,
        contratosAgregados: {
          confirmados: 0,
          activos: contratosActivos,
          porActivarse: contratosPorActivar,
          retiros: 0,
          cancelados: 0
        },
        tiemposActivacion: tiemposActivacion
      };
    } catch (error) {
      console.error('Error in getMetricasAgregadasAgentes:', error);
      throw error;
    }
  }

  /**
   * Obtiene métricas agregadas (promedio) de todos los colaboradores
   */
  async getMetricasAgregadasColaboradores(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const colaboradores = await this.userRepository.find({
        where: { role: Roles.Colaborador, ...this.userWhere(scope) }
      });

      if (colaboradores.length === 0) {
        return {
          cumplimientoObjetivo: { porcentaje: 0, ventas: 0, objetivo: 0 },
          historicoMensual: [],
          totalColaboradores: 0
        };
      }

      // Obtener cumplimiento de objetivo promedio
      let totalVentas = 0;
      const objetivoPorColaborador = 10; // Objetivo predeterminado por colaborador

      for (const colaborador of colaboradores) {
        const contracts = await this.contractRepository.count({
          where: {
            user: { id: colaborador.id },
            payed: true,
            isDraft: false
          }
        });
        totalVentas += contracts;
      }

      const totalObjetivo = colaboradores.length * objetivoPorColaborador;
      const porcentajeCumplimiento = totalObjetivo > 0
        ? Math.round((totalVentas / totalObjetivo) * 100)
        : 0;

      // Histórico mensual agregado
      const currentYear = new Date().getFullYear();
      const currentMonth = new Date().getMonth();
      const historico = [];

      for (let i = 5; i >= 0; i--) {
        const month = currentMonth - i;
        const year = month < 0 ? currentYear - 1 : currentYear;
        const adjustedMonth = month < 0 ? 12 + month : month;

        const contratos = await this.contractRepository.count({
          where: {
            user: { id: In(colaboradores.map(c => c.id)) },
            createdAt: monthFilter(year, adjustedMonth),
            payed: true
          }
        });

        const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
        historico.push({
          mes: monthNames[adjustedMonth],
          year,
          contratos: Math.round(contratos / colaboradores.length) // Promedio por colaborador
        });
      }

      return {
        cumplimientoObjetivo: {
          porcentaje: porcentajeCumplimiento,
          ventas: totalVentas,
          objetivo: totalObjetivo
        },
        historicoMensual: historico,
        totalColaboradores: colaboradores.length
      };
    } catch (error) {
      console.error('Error in getMetricasAgregadasColaboradores:', error);
      throw error;
    }
  }

  /**
   * Obtiene las posibles renovaciones generales de todos los agentes
   */
  async getPosiblesRenovacionesGeneralAgentes(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentDate = new Date();
      const futureDate = new Date();
      futureDate.setMonth(futureDate.getMonth() + 3); // Próximos 3 meses

      // Obtener todos los agentes (o sólo los del alcance)
      const agentes = await this.userRepository.find({
        where: {
          role: Roles.Agente,
          ...this.userWhere(scope)
        }
      });

      // Obtener contratos que están próximos a expirar de todos los agentes
      const contratosProximosAExpirar = await this.contractRepository.find({
        where: {
          user: { id: In(agentes.map(a => a.id)) },
          expiresAt: Between(currentDate, futureDate),
          payed: true,
          isDraft: false
        },
        relations: ['customer', 'company', 'rate', 'user'],
        order: {
          expiresAt: 'ASC'
        }
      });

      // Agrupar por mes de expiración
      const renovacionesPorMes = new Map();

      contratosProximosAExpirar.forEach(contract => {
        if (contract.expiresAt) {
          const monthKey = new Date(contract.expiresAt).toISOString().slice(0, 7); // YYYY-MM
          if (renovacionesPorMes.has(monthKey)) {
            renovacionesPorMes.set(monthKey, renovacionesPorMes.get(monthKey) + 1);
          } else {
            renovacionesPorMes.set(monthKey, 1);
          }
        }
      });

      const distribucionMensual = Array.from(renovacionesPorMes.entries())
        .map(([mes, cantidad]) => ({
          mes,
          cantidad
        }))
        .sort((a, b) => a.mes.localeCompare(b.mes));

      return {
        total: contratosProximosAExpirar.length,
        contratos: contratosProximosAExpirar.map(c => ({
          id: c.id,
          uuid: c.uuid,
          cliente: c.customer?.name || 'N/A',
          compania: c.company?.name || 'N/A',
          tipo: c.type,
          agente: c.user ? `${c.user.name} ${c.user.firstSurname}`.trim() : 'N/A',
          expira: c.expiresAt,
          diasRestantes: Math.ceil((new Date(c.expiresAt!).getTime() - currentDate.getTime()) / (1000 * 60 * 60 * 24))
        })),
        distribucionMensual
      };
    } catch (error) {
      console.error('Error in getPosiblesRenovacionesGeneralAgentes:', error);
      throw error;
    }
  }

  // ===== SECCIÓN CLIENTES Y CONTRATOS =====

  async getDistribucionClientes(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      let customers;
      if (scope.userIds) {
        // Sólo clientes con algún contrato de los usuarios del alcance
        customers = await this.customerRepository
          .createQueryBuilder('customer')
          .where(qb => {
            const sub = qb.subQuery()
              .select('contract.customerId')
              .from(Contract, 'contract')
              .where('contract.userId IN (:...scopeUserIds)')
              .getQuery();
            return `customer.id IN ${sub}`;
          })
          .setParameter('scopeUserIds', scope.userIds)
          .getMany();
      } else {
        customers = await this.customerRepository.find();
      }

      let particulares = 0;
      let empresas = 0;

      customers.forEach(customer => {
        // Asumir que si tiene CIF es empresa, sino particular
        if (customer.cif && customer.cif.length > 0) {
          empresas++;
        } else {
          particulares++;
        }
      });

      const total = customers.length;

      return {
        particulares: {
          cantidad: particulares,
          porcentaje: total > 0 ? Math.round((particulares / total) * 100) : 0
        },
        empresas: {
          cantidad: empresas,
          porcentaje: total > 0 ? Math.round((empresas / total) * 100) : 0
        },
        total
      };
    } catch (error) {
      console.error('Error in getDistribucionClientes:', error);
      throw error;
    }
  }

  async getDistribucionPorServicios(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const contracts = await this.contractRepository.find({
        where: { ...this.ownerWhere(scope) }
      });

      const serviciosMap = new Map();

      contracts.forEach(contract => {
        const servicio = contract.type || 'Sin tipo';
        if (serviciosMap.has(servicio)) {
          serviciosMap.set(servicio, serviciosMap.get(servicio) + 1);
        } else {
          serviciosMap.set(servicio, 1);
        }
      });

      const total = contracts.length;
      const distribucion = Array.from(serviciosMap.entries()).map(([servicio, cantidad]) => ({
        servicio,
        cantidad,
        porcentaje: total > 0 ? Math.round((cantidad / total) * 100) : 0
      }));

      return {
        distribucion,
        total
      };
    } catch (error) {
      console.error('Error in getDistribucionPorServicios:', error);
      throw error;
    }
  }

  async getDistribucionPorCompania(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const contracts = await this.contractRepository.find({
        where: { ...this.ownerWhere(scope) },
        relations: ['company']
      });

      const companiasMap = new Map();

      contracts.forEach(contract => {
        const compania = contract.company?.name || 'Sin compañía';
        if (companiasMap.has(compania)) {
          companiasMap.set(compania, companiasMap.get(compania) + 1);
        } else {
          companiasMap.set(compania, 1);
        }
      });

      const total = contracts.length;
      const distribucion = Array.from(companiasMap.entries()).map(([compania, cantidad]) => ({
        compania,
        cantidad,
        porcentaje: total > 0 ? Math.round((cantidad / total) * 100) : 0
      }));

      return distribucion.sort((a, b) => b.cantidad - a.cantidad);
    } catch (error) {
      console.error('Error in getDistribucionPorCompania:', error);
      throw error;
    }
  }

  async getClientesReferidos(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const contracts = await this.contractRepository.find({
        where: { ...this.ownerWhere(scope) },
        relations: ['channel']
      });

      const origenesMap = new Map();

      contracts.forEach(contract => {
        const origen = contract.channel?.name || 'Cartera propia';
        if (origenesMap.has(origen)) {
          origenesMap.set(origen, origenesMap.get(origen) + 1);
        } else {
          origenesMap.set(origen, 1);
        }
      });

      const total = contracts.length;
      const distribucion = Array.from(origenesMap.entries()).map(([origen, cantidad]) => ({
        origen,
        cantidad,
        porcentaje: total > 0 ? Math.round((cantidad / total) * 100) : 0
      }));

      return distribucion.sort((a, b) => b.cantidad - a.cantidad);
    } catch (error) {
      console.error('Error in getClientesReferidos:', error);
      throw error;
    }
  }

  async getContratosRenovables(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentDate = new Date();
      const futureDate = new Date();
      futureDate.setMonth(futureDate.getMonth() + 3); // Próximos 3 meses

      const renovablesQb = this.contractRepository
        .createQueryBuilder('contract')
        .leftJoinAndSelect('contract.customer', 'customer')
        .leftJoinAndSelect('contract.company', 'company')
        .leftJoinAndSelect('contract.rate', 'rate')
        .where('contract.expiresAt IS NOT NULL')
        .andWhere('contract.expiresAt BETWEEN :start AND :end', { start: currentDate, end: futureDate });
      const contratosRenovables = await this.applyScope(renovablesQb, 'contract', scope)
        .orderBy('contract.expiresAt', 'ASC')
        .getMany();

      const renovablesPorMes = new Map();

      contratosRenovables.forEach(contract => {
        if (contract.expiresAt) {
          const monthKey = new Date(contract.expiresAt).toISOString().slice(0, 7);
          if (renovablesPorMes.has(monthKey)) {
            renovablesPorMes.set(monthKey, renovablesPorMes.get(monthKey) + 1);
          } else {
            renovablesPorMes.set(monthKey, 1);
          }
        }
      });

      const distribucion = Array.from(renovablesPorMes.entries()).map(([mes, cantidad]) => ({
        mes,
        cantidad
      })).sort((a, b) => a.mes.localeCompare(b.mes));

      return {
        contratos: contratosRenovables.map(c => ({
          id: c.id,
          cliente: c.customer?.name || 'N/A',
          compania: c.company?.name || 'N/A',
          tipo: c.type,
          expira: c.expiresAt
        })),
        total: contratosRenovables.length,
        distribucionMensual: distribucion
      };
    } catch (error) {
      console.error('Error in getContratosRenovables:', error);
      throw error;
    }
  }

  // ===== SECCIÓN PIZARRA SEMANAL =====

  async getPizarraEnVivo(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentDate = new Date();
      const currentWeek = this.getWeekNumber(currentDate);
      const currentYear = currentDate.getFullYear();
      const weekDays = ['L', 'M', 'X', 'J', 'V'];

      // Obtener todos los usuarios agentes y colaboradores (o sólo los del alcance)
      const agents = await this.userRepository.find({
        where: {
          role: In([Roles.Agente, Roles.Colaborador]),
          ...this.userWhere(scope)
        }
      });

      const pizarra = await Promise.all(agents.map(async (agent) => {
        const weeklyData: any = {};
        let totalWeek = 0;

        // Calcular ventas por día de la semana
        for (let i = 0; i < 5; i++) {
          const dayDate = this.getDateOfWeek(currentWeek, currentYear, i + 1);
          const nextDay = new Date(dayDate);
          nextDay.setDate(nextDay.getDate() + 1);

          const dayContracts = await this.contractRepository.count({
            where: {
              user: { id: agent.id },
              createdAt: dateRange(dayDate, nextDay),
              payed: true
            }
          });

          weeklyData[weekDays[i]] = dayContracts;
          totalWeek += dayContracts;
        }

        // Objetivo semanal (basado en objetivo mensual / 4)
        const objetivoSemanal = OBJETIVO_SEMANAL_AGENTE; // objetivo mensual / 4
        const fullName = `${agent.name} ${agent.firstSurname} ${agent.secondSurname}`.trim();

        return {
          id: agent.id,
          name: fullName || agent.username,
          avatar: agent.imageUri,
          role: agent.role,
          turno: agent.shift || 'morning',
          ventasDiarias: weeklyData,
          totalSemana: totalWeek,
          objetivo: objetivoSemanal,
          porcentaje: Math.min(100, Math.round((totalWeek / objetivoSemanal) * 100))
        };
      }));

      // Ordenar por total de la semana (ranking)
      const ranking = pizarra.sort((a, b) => b.totalSemana - a.totalSemana);

      // Separar por turno
      const manana = ranking.filter(a => a.turno === 'morning');
      const tarde = ranking.filter(a => a.turno === 'evening');

      // Calcular objetivo semanal global
      const totalVentas = ranking.reduce((sum, a) => sum + a.totalSemana, 0);
      const objetivoGlobal = ranking.length * OBJETIVO_SEMANAL_AGENTE;

      return {
        ranking,
        manana,
        tarde,
        totalVentas,
        objetivoGlobal,
        porcentajeObjetivo: objetivoGlobal > 0 ? Math.min(100, Math.round((totalVentas / objetivoGlobal) * 100)) : 0,
        ultimaActualizacion: new Date()
      };
    } catch (error) {
      console.error('Error in getPizarraEnVivo:', error);
      throw error;
    }
  }

  async getVentasPorTurno(scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const currentMonth = new Date().getMonth();
      const currentYear = new Date().getFullYear();

      const agentesManana = await this.userRepository.find({
        where: {
          shift: 'morning' as any,
          role: In([Roles.Agente, Roles.Colaborador]),
          ...this.userWhere(scope)
        }
      });

      const agentesTarde = await this.userRepository.find({
        where: {
          shift: 'evening' as any,
          role: In([Roles.Agente, Roles.Colaborador]),
          ...this.userWhere(scope)
        }
      });

      const ventasManana = await Promise.all(agentesManana.map(async (agent) => {
        return await this.contractRepository.count({
          where: {
            user: { id: agent.id },
            createdAt: monthFilter(currentYear, currentMonth),
            payed: true
          }
        });
      }));

      const ventasTarde = await Promise.all(agentesTarde.map(async (agent) => {
        return await this.contractRepository.count({
          where: {
            user: { id: agent.id },
            createdAt: monthFilter(currentYear, currentMonth),
            payed: true
          }
        });
      }));

      const totalManana = ventasManana.reduce((sum, v) => sum + v, 0);
      const totalTarde = ventasTarde.reduce((sum, v) => sum + v, 0);

      return {
        manana: {
          total: totalManana,
          agentes: agentesManana.length,
          promedio: agentesManana.length > 0 ? Math.round(totalManana / agentesManana.length) : 0
        },
        tarde: {
          total: totalTarde,
          agentes: agentesTarde.length,
          promedio: agentesTarde.length > 0 ? Math.round(totalTarde / agentesTarde.length) : 0
        },
        total: totalManana + totalTarde
      };
    } catch (error) {
      console.error('Error in getVentasPorTurno:', error);
      throw error;
    }
  }

  // ===== MÉTODOS ESPECÍFICOS POR ROL =====

  /**
   * Obtiene solo los usuarios con rol de Agente
   */
  async getAgentes(limit?: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const query: any = {
        where: { role: Roles.Agente, ...this.userWhere(scope) },
        relations: ['contracts']
      };

      if (limit) {
        query.take = limit;
      }

      return await this.userRepository.find(query);
    } catch (error) {
      console.error('Error in getAgentes:', error);
      throw error;
    }
  }

  /**
   * Obtiene solo los usuarios con rol de Colaborador
   */
  async getColaboradores(limit?: number, scope: DashboardScope = GLOBAL_SCOPE) {
    try {
      const query: any = {
        where: { role: Roles.Colaborador, ...this.userWhere(scope) },
        relations: ['contracts']
      };

      if (limit) {
        query.take = limit;
      }

      return await this.userRepository.find(query);
    } catch (error) {
      console.error('Error in getColaboradores:', error);
      throw error;
    }
  }

  /**
   * Obtiene todos los usuarios no-admin (Agentes y Colaboradores)
   */
  async getAllNonAdminUsers(limit?: number) {
    try {
      const query: any = {
        where: {
          role: In([Roles.Agente, Roles.Colaborador])
        },
        relations: ['contracts']
      };

      if (limit) {
        query.take = limit;
      }

      return await this.userRepository.find(query);
    } catch (error) {
      console.error('Error in getAllNonAdminUsers:', error);
      throw error;
    }
  }

  /**
   * Obtiene el perfil completo de un usuario (Agente o Colaborador)
   */
  async getUserProfile(userId: number) {
    try {
      // Obtener datos del usuario
      const user = await this.userRepository.findOne({
        where: { id: userId },
        relations: ['contracts']
      });

      if (!user) {
        throw new Error('Usuario no encontrado');
      }

      const fullName = `${user.name} ${user.firstSurname} ${user.secondSurname}`.trim();

      // Obtener estadísticas del colaborador
      const stats = await this.getColaboradorStats(userId);

      // Obtener histórico de comisiones (últimos 6 meses)
      const historialComisiones = await this.getHistorialComisionesPorUsuario(userId, 6);

      // Obtener distribución de clientes por tipo
      const clientesPorTipo = await this.getClientesPorTipo(userId);

      // Obtener cumplimiento de objetivo
      const cumplimientoObjetivo = await this.getCumplimientoObjetivo(userId);

      // Obtener histórico mensual (últimos 6 meses)
      const historicoMensual = await this.getHistoricoMensual(userId, 6);

      // Obtener tiempos de activación por compañía
      const tiemposActivacion = await this.getTiemposActivacionPorCompania(userId);

      return {
        // Datos del usuario
        id: user.id,
        uuid: user.uuid,
        name: fullName || user.username,
        email: user.email,
        role: user.role,
        avatar: user.imageUri,
        shift: user.shift,
        phone: user.phone,
        startDate: user.startDate,

        // Estadísticas principales
        stats,

        // Históricos
        historialComisiones,
        historicoMensual,

        // Distribución de clientes
        clientesPorTipo,

        // Cumplimiento
        cumplimientoObjetivo,

        // Tiempos de activación por compañía
        tiemposActivacion
      };
    } catch (error) {
      console.error('Error in getUserProfile:', error);
      throw error;
    }
  }
}