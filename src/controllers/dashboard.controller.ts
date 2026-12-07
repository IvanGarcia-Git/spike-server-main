import { Request, Response } from 'express';
import { DashboardService, DashboardScope, GLOBAL_SCOPE } from '../services/dashboard.service';
import { Roles } from '../enums/roles.enum';

const FORBIDDEN_MESSAGE = 'No tienes permiso para ver estas estadísticas';

/**
 * Alcance de datos según el usuario autenticado (req.user, payload del JWT).
 * Sólo el rol "colaborador" queda restringido a sus propios datos;
 * admin y agente mantienen la vista global.
 */
function getScope(req: Request): DashboardScope {
  const user = (req as any).user;
  if (user?.role === Roles.Colaborador) {
    const id = Number(user.userId);
    // Si el token no trae un id válido, se usa un id imposible para no devolver nada
    return { userIds: [Number.isInteger(id) ? id : -1] };
  }
  return GLOBAL_SCOPE;
}

/**
 * Para endpoints por usuario (/colaborador/:userId/*): un colaborador sólo puede
 * consultar sus propias estadísticas. Devuelve false (y responde 403) si no puede.
 */
function ensureCanViewUser(req: Request, res: Response, targetUserId: number): boolean {
  const user = (req as any).user;
  if (user?.role === Roles.Colaborador && Number(user.userId) !== targetUserId) {
    res.status(403).json({ message: FORBIDDEN_MESSAGE });
    return false;
  }
  return true;
}

/** Fecha inicial de un filtro. "YYYY-MM-DD" se interpreta como 00:00 hora local. */
function parseStartDate(value: unknown): Date | undefined {
  if (!value) return undefined;
  const str = String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(str);
  return isNaN(d.getTime()) ? undefined : d;
}

/**
 * Fecha final de un filtro convertida en límite EXCLUSIVO.
 * "YYYY-MM-DD" (día completo, inclusivo para el usuario) → 00:00 del día siguiente.
 * Un datetime completo se usa tal cual.
 */
function parseEndDateExclusive(value: unknown): Date | undefined {
  if (!value) return undefined;
  const str = String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  const d = new Date(str);
  return isNaN(d.getTime()) ? undefined : d;
}

export class DashboardController {
  private dashboardService: DashboardService;

  constructor() {
    this.dashboardService = new DashboardService();
  }

  async getGeneralStats(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.userId;
      const stats = await this.dashboardService.getGeneralStats(userId, getScope(req));
      res.json(stats);
    } catch (error) {
      console.error('Error getting general stats:', error);
      res.status(500).json({ message: 'Error obteniendo estadísticas generales' });
    }
  }

  async getTopAgents(req: Request, res: Response) {
    try {
      const { limit = 5 } = req.query;
      const agents = await this.dashboardService.getTopAgents(Number(limit), getScope(req));
      res.json(agents);
    } catch (error) {
      console.error('Error getting top agents:', error);
      res.status(500).json({ message: 'Error obteniendo top agentes' });
    }
  }

  async getLeadsByState(req: Request, res: Response) {
    try {
      const leadStates = await this.dashboardService.getLeadsByState(getScope(req));
      res.json(leadStates);
    } catch (error) {
      console.error('Error getting leads by state:', error);
      res.status(500).json({ message: 'Error obteniendo leads por estado' });
    }
  }

  async getMonthlySales(req: Request, res: Response) {
    try {
      const { year = new Date().getFullYear() } = req.query;
      const sales = await this.dashboardService.getMonthlySales(Number(year), getScope(req));
      res.json(sales);
    } catch (error) {
      console.error('Error getting monthly sales:', error);
      res.status(500).json({ message: 'Error obteniendo ventas mensuales' });
    }
  }

  async getUpcomingLiquidations(req: Request, res: Response) {
    try {
      const { limit = 5 } = req.query;
      const liquidations = await this.dashboardService.getUpcomingLiquidations(Number(limit), getScope(req));
      res.json(liquidations);
    } catch (error) {
      console.error('Error getting upcoming liquidations:', error);
      res.status(500).json({ message: 'Error obteniendo próximas liquidaciones' });
    }
  }

  async getFullDashboard(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.userId;
      const dashboard = await this.dashboardService.getFullDashboard(userId, getScope(req));
      res.json(dashboard);
    } catch (error) {
      console.error('Error getting full dashboard:', error);
      res.status(500).json({ message: 'Error obteniendo dashboard completo' });
    }
  }

  async getWeeklyActivity(req: Request, res: Response) {
    try {
      const weeklyActivity = await this.dashboardService.getWeeklyActivity(getScope(req));
      res.json(weeklyActivity);
    } catch (error) {
      console.error('Error getting weekly activity:', error);
      res.status(500).json({ message: 'Error obteniendo actividad semanal' });
    }
  }

  async getContractsByState(req: Request, res: Response) {
    try {
      const contracts = await this.dashboardService.getContractsByState(getScope(req));
      res.json(contracts);
    } catch (error) {
      console.error('Error getting contracts by state:', error);
      res.status(500).json({ message: 'Error obteniendo contratos por estado' });
    }
  }

  async getActivityCalendar(req: Request, res: Response) {
    try {
      const calendar = await this.dashboardService.getActivityCalendar(getScope(req));
      res.json(calendar);
    } catch (error) {
      console.error('Error getting activity calendar:', error);
      res.status(500).json({ message: 'Error obteniendo calendario de actividad' });
    }
  }

  async getFinancialMetrics(req: Request, res: Response) {
    try {
      const metrics = await this.dashboardService.getFinancialMetrics(getScope(req));
      res.json(metrics);
    } catch (error) {
      console.error('Error getting financial metrics:', error);
      res.status(500).json({ message: 'Error obteniendo métricas financieras' });
    }
  }

  async getSalesVsTarget(req: Request, res: Response) {
    try {
      const sales = await this.dashboardService.getSalesVsTarget(getScope(req));
      res.json(sales);
    } catch (error) {
      console.error('Error getting sales vs target:', error);
      res.status(500).json({ message: 'Error obteniendo ventas vs objetivo' });
    }
  }

  async getHistoricalLiquidations(req: Request, res: Response) {
    try {
      const liquidations = await this.dashboardService.getHistoricalLiquidations(getScope(req));
      res.json(liquidations);
    } catch (error) {
      console.error('Error getting historical liquidations:', error);
      res.status(500).json({ message: 'Error obteniendo liquidaciones históricas' });
    }
  }

  // ===== NUEVOS ENDPOINTS FACTURACIÓN =====

  async getIngresosPorTarifa(req: Request, res: Response) {
    try {
      const { startDate, endDate } = req.query;
      const start = parseStartDate(startDate);
      const end = parseEndDateExclusive(endDate);

      const ingresos = await this.dashboardService.getIngresosPorTarifa(start, end, getScope(req));
      res.json(ingresos);
    } catch (error) {
      console.error('Error getting ingresos por tarifa:', error);
      res.status(500).json({ message: 'Error obteniendo ingresos por tarifa' });
    }
  }

  async getCobradoVsPorCobrar(req: Request, res: Response) {
    try {
      const { startDate, endDate } = req.query;
      const start = parseStartDate(startDate);
      const end = parseEndDateExclusive(endDate);

      const data = await this.dashboardService.getCobradoVsPorCobrar(start, end, getScope(req));
      res.json(data);
    } catch (error) {
      console.error('Error getting cobrado vs por cobrar:', error);
      res.status(500).json({ message: 'Error obteniendo cobrado vs por cobrar' });
    }
  }

  async getFuentesIngreso(req: Request, res: Response) {
    try {
      const { startDate, endDate } = req.query;
      const start = parseStartDate(startDate);
      const end = parseEndDateExclusive(endDate);

      const fuentes = await this.dashboardService.getFuentesIngreso(start, end, getScope(req));
      res.json(fuentes);
    } catch (error) {
      console.error('Error getting fuentes ingreso:', error);
      res.status(500).json({ message: 'Error obteniendo fuentes de ingreso' });
    }
  }

  async getObjetivosVenta(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.userId;
      const objetivos = await this.dashboardService.getObjetivosVenta(userId);
      res.json(objetivos);
    } catch (error) {
      console.error('Error getting objetivos venta:', error);
      res.status(500).json({ message: 'Error obteniendo objetivos de venta' });
    }
  }

  async getIngresosRecurrentes(req: Request, res: Response) {
    try {
      const ingresos = await this.dashboardService.getIngresosRecurrentes(getScope(req));
      res.json(ingresos);
    } catch (error) {
      console.error('Error getting ingresos recurrentes:', error);
      res.status(500).json({ message: 'Error obteniendo ingresos recurrentes' });
    }
  }

  // ===== NUEVOS ENDPOINTS COLABORADORES/AGENTES =====

  async getColaboradorStats(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const stats = await this.dashboardService.getColaboradorStats(Number(userId));
      res.json(stats);
    } catch (error) {
      console.error('Error getting colaborador stats:', error);
      res.status(500).json({ message: 'Error obteniendo estadísticas de colaborador' });
    }
  }

  async getClientesPorTipo(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const distribucion = await this.dashboardService.getClientesPorTipo(Number(userId));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting clientes por tipo:', error);
      res.status(500).json({ message: 'Error obteniendo clientes por tipo' });
    }
  }

  async getTiemposActivacionPorCompania(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.userId;
      const tiempos = await this.dashboardService.getTiemposActivacionPorCompania(userId, getScope(req));
      res.json(tiempos);
    } catch (error) {
      console.error('Error getting tiempos activacion:', error);
      res.status(500).json({ message: 'Error obteniendo tiempos de activación' });
    }
  }

  async getHistorialComisionesPorUsuario(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const { limit = 10 } = req.query;
      const historial = await this.dashboardService.getHistorialComisionesPorUsuario(Number(userId), Number(limit));
      res.json(historial);
    } catch (error) {
      console.error('Error getting historial comisiones:', error);
      res.status(500).json({ message: 'Error obteniendo historial de comisiones' });
    }
  }

  async getCumplimientoObjetivo(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const cumplimiento = await this.dashboardService.getCumplimientoObjetivo(Number(userId));
      res.json(cumplimiento);
    } catch (error) {
      console.error('Error getting cumplimiento objetivo:', error);
      res.status(500).json({ message: 'Error obteniendo cumplimiento de objetivo' });
    }
  }

  async getHistoricoMensual(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const { meses = 6 } = req.query;
      const historico = await this.dashboardService.getHistoricoMensual(Number(userId), Number(meses));
      res.json(historico);
    } catch (error) {
      console.error('Error getting historico mensual:', error);
      res.status(500).json({ message: 'Error obteniendo histórico mensual' });
    }
  }

  // ===== NUEVOS ENDPOINTS CLIENTES/CONTRATOS =====

  async getDistribucionClientes(req: Request, res: Response) {
    try {
      const distribucion = await this.dashboardService.getDistribucionClientes(getScope(req));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting distribucion clientes:', error);
      res.status(500).json({ message: 'Error obteniendo distribución de clientes' });
    }
  }

  async getDistribucionPorServicios(req: Request, res: Response) {
    try {
      const distribucion = await this.dashboardService.getDistribucionPorServicios(getScope(req));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting distribucion servicios:', error);
      res.status(500).json({ message: 'Error obteniendo distribución por servicios' });
    }
  }

  async getDistribucionPorCompania(req: Request, res: Response) {
    try {
      const distribucion = await this.dashboardService.getDistribucionPorCompania(getScope(req));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting distribucion compania:', error);
      res.status(500).json({ message: 'Error obteniendo distribución por compañía' });
    }
  }

  async getClientesReferidos(req: Request, res: Response) {
    try {
      const referidos = await this.dashboardService.getClientesReferidos(getScope(req));
      res.json(referidos);
    } catch (error) {
      console.error('Error getting clientes referidos:', error);
      res.status(500).json({ message: 'Error obteniendo clientes referidos' });
    }
  }

  async getContratosRenovables(req: Request, res: Response) {
    try {
      const renovables = await this.dashboardService.getContratosRenovables(getScope(req));
      res.json(renovables);
    } catch (error) {
      console.error('Error getting contratos renovables:', error);
      res.status(500).json({ message: 'Error obteniendo contratos renovables' });
    }
  }

  // ===== NUEVOS ENDPOINTS PIZARRA SEMANAL =====

  async getPizarraEnVivo(req: Request, res: Response) {
    try {
      const pizarra = await this.dashboardService.getPizarraEnVivo(getScope(req));
      res.json(pizarra);
    } catch (error) {
      console.error('Error getting pizarra en vivo:', error);
      res.status(500).json({ message: 'Error obteniendo pizarra en vivo' });
    }
  }

  async getVentasPorTurno(req: Request, res: Response) {
    try {
      const ventas = await this.dashboardService.getVentasPorTurno(getScope(req));
      res.json(ventas);
    } catch (error) {
      console.error('Error getting ventas por turno:', error);
      res.status(500).json({ message: 'Error obteniendo ventas por turno' });
    }
  }

  // ===== NUEVOS ENDPOINTS DE LISTADO POR ROL =====

  async getAgentesLista(req: Request, res: Response) {
    try {
      const { limit } = req.query;
      const agentes = await this.dashboardService.getAgentes(limit ? Number(limit) : undefined, getScope(req));
      res.json(agentes);
    } catch (error) {
      console.error('Error getting agentes lista:', error);
      res.status(500).json({ message: 'Error obteniendo lista de agentes' });
    }
  }

  async getColaboradoresLista(req: Request, res: Response) {
    try {
      const { limit } = req.query;
      const colaboradores = await this.dashboardService.getColaboradores(limit ? Number(limit) : undefined, getScope(req));
      res.json(colaboradores);
    } catch (error) {
      console.error('Error getting colaboradores lista:', error);
      res.status(500).json({ message: 'Error obteniendo lista de colaboradores' });
    }
  }

  async getPosiblesRenovacionesPorAgente(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      if (!ensureCanViewUser(req, res, Number(userId))) return;
      const renovaciones = await this.dashboardService.getPosiblesRenovacionesPorAgente(Number(userId));
      res.json(renovaciones);
    } catch (error) {
      console.error('Error getting posibles renovaciones:', error);
      res.status(500).json({ message: 'Error obteniendo posibles renovaciones' });
    }
  }

  async getContratosGeneralesPorCompania(req: Request, res: Response) {
    try {
      const contratos = await this.dashboardService.getContratosGeneralesPorCompania(getScope(req));
      res.json(contratos);
    } catch (error) {
      console.error('Error getting contratos generales por compañía:', error);
      res.status(500).json({ message: 'Error obteniendo contratos por compañía' });
    }
  }

  async getDistribucionClientesGeneralAgentes(req: Request, res: Response) {
    try {
      const distribucion = await this.dashboardService.getDistribucionClientesGeneralAgentes(getScope(req));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting distribucion clientes general agentes:', error);
      res.status(500).json({ message: 'Error obteniendo distribución de clientes de agentes' });
    }
  }

  async getPosiblesRenovacionesGeneralAgentes(req: Request, res: Response) {
    try {
      const renovaciones = await this.dashboardService.getPosiblesRenovacionesGeneralAgentes(getScope(req));
      res.json(renovaciones);
    } catch (error) {
      console.error('Error getting posibles renovaciones general agentes:', error);
      res.status(500).json({ message: 'Error obteniendo posibles renovaciones de agentes' });
    }
  }

  async getDistribucionClientesGeneralColaboradores(req: Request, res: Response) {
    try {
      const distribucion = await this.dashboardService.getDistribucionClientesGeneralColaboradores(getScope(req));
      res.json(distribucion);
    } catch (error) {
      console.error('Error getting distribucion clientes general colaboradores:', error);
      res.status(500).json({ message: 'Error obteniendo distribución de clientes de colaboradores' });
    }
  }

  async getMetricasAgregadasAgentes(req: Request, res: Response) {
    try {
      const metricas = await this.dashboardService.getMetricasAgregadasAgentes(getScope(req));
      res.json(metricas);
    } catch (error) {
      console.error('Error getting metricas agregadas agentes:', error);
      res.status(500).json({ message: 'Error obteniendo métricas agregadas de agentes' });
    }
  }

  async getMetricasAgregadasColaboradores(req: Request, res: Response) {
    try {
      const metricas = await this.dashboardService.getMetricasAgregadasColaboradores(getScope(req));
      res.json(metricas);
    } catch (error) {
      console.error('Error getting metricas agregadas colaboradores:', error);
      res.status(500).json({ message: 'Error obteniendo métricas agregadas de colaboradores' });
    }
  }
}