import { Customer, CustomerCommercialStatus } from "../models/customer.entity";
import { dataSource } from "../../app-data-source";
import { Contract } from "../models/contract.entity";
import { FindOptionsRelations, FindOptionsWhere } from "typeorm";
import { ValidationService } from "./validation.service";
import { NotFoundError, ValidationError } from "../errors/app-errors";
import { ErrorMessages } from "../errors/error-messages";

export module CustomersService {
  /**
   * Valida los datos de un cliente antes de crear/actualizar
   * @param requireEmail - Si es true, el email es obligatorio. Default: false (email opcional)
   */
  const validateCustomerData = (
    customerData: Partial<Customer>,
    isCreate: boolean = true,
    requireEmail: boolean = false
  ): void => {
    // Validaciones obligatorias solo en creación
    if (isCreate) {
      ValidationService.required(customerData.name, "name", "Nombre");
      ValidationService.required(customerData.surnames, "surnames", "Apellidos");
      ValidationService.required(customerData.nationalId, "nationalId", "DNI/NIE/NIF");
      // Email solo obligatorio si es factura electrónica
      if (requireEmail) {
        ValidationService.required(customerData.email, "email", "Email");
      }
      ValidationService.required(customerData.phoneNumber, "phoneNumber", "Teléfono");
      ValidationService.required(customerData.address, "address", "Dirección");
      ValidationService.required(customerData.zipCode, "zipCode", "Código postal");
      ValidationService.required(customerData.province, "province", "Provincia");
      ValidationService.required(customerData.populace, "populace", "Población");
      ValidationService.required(customerData.iban, "iban", "IBAN");
    }

    // Validaciones de formato (siempre que el campo tenga valor)
    if (customerData.email) {
      ValidationService.email(customerData.email, "email", "Email");
    }

    if (customerData.phoneNumber) {
      ValidationService.phoneSpain(customerData.phoneNumber, "phoneNumber", "Teléfono");
    }

    if (customerData.nationalId) {
      ValidationService.nationalIdSpain(customerData.nationalId, "nationalId", "DNI/NIE/NIF");
    }

    if (customerData.iban) {
      ValidationService.ibanSpain(customerData.iban, "iban", "IBAN");
    }

    if (customerData.zipCode) {
      ValidationService.zipCodeSpain(customerData.zipCode, "zipCode", "Código postal");
    }

    // Validaciones de longitud
    if (customerData.name) {
      ValidationService.length(customerData.name, "name", { min: 2, max: 100 }, "Nombre");
    }

    if (customerData.surnames) {
      ValidationService.length(customerData.surnames, "surnames", { min: 2, max: 150 }, "Apellidos");
    }

    if (customerData.contactEmail) {
      ValidationService.email(customerData.contactEmail, "contactEmail", "Email de contacto");
    }

    if (customerData.contactPhone) {
      ValidationService.phoneSpain(customerData.contactPhone, "contactPhone", "Teléfono de contacto");
    }

    if (customerData.contactName) {
      ValidationService.length(customerData.contactName, "contactName", { min: 2, max: 120 }, "Nombre de contacto");
    }

    if (
      customerData.commercialStatus &&
      !Object.values(CustomerCommercialStatus).includes(customerData.commercialStatus)
    ) {
      throw new ValidationError("Estado comercial no válido", {
        field: "commercialStatus",
        value: customerData.commercialStatus,
      });
    }
  };

  export const create = async (
    customerData: Partial<Customer> & { requireEmail?: boolean; isDraft?: boolean }
  ): Promise<Customer> => {
    const customerRepository = dataSource.getRepository(Customer);

    // Extraer requireEmail del body (default false - email es opcional).
    // isDraft: el cliente pertenece a un contrato en borrador, así que se guarda
    // con los datos que haya (solo se valida el formato de lo que venga relleno).
    const { requireEmail = false, isDraft = false, ...customerFields } = customerData;

    // Validar datos del cliente
    // En borrador no se valida nada: se guarda lo que haya, aunque esté incompleto
    // o a medio escribir. Las validaciones se aplican al guardar como contrato.
    if (!isDraft) {
      validateCustomerData(customerFields, true, requireEmail);
    }

    const newCustomer = customerRepository.create(customerFields);

    return await customerRepository.save(newCustomer);
  };

  export const getOne = async (
    where: FindOptionsWhere<Customer>,
    relations: FindOptionsRelations<Customer> = {}
  ): Promise<Customer | null> => {
    const customerRepository = dataSource.getRepository(Customer);

    return await customerRepository.findOne({ where, relations });
  };

  export const getAll = async (): Promise<Customer[]> => {
    const customerRepository = dataSource.getRepository(Customer);
    return await customerRepository.find({
      order: {
        name: "ASC",
        surnames: "ASC",
      },
    });
  };

  export const update = async (
    uuid: string,
    customerData: Partial<Customer> & { isDraft?: boolean }
  ): Promise<Customer> => {
    const customerRepository = dataSource.getRepository(Customer);
    const customerToUpdate = await customerRepository.findOne({
      where: { uuid },
    });

    if (!customerToUpdate) {
      throw new NotFoundError("Cliente", uuid);
    }

    const { isDraft = false, ...customerFields } = customerData;

    // Borrador: no se valida nada, siempre que el cliente no tenga ya algún
    // contrato definitivo (en ese caso sus datos deben seguir siendo válidos).
    let skipValidation = false;
    if (isDraft) {
      const finalContracts = await dataSource
        .getRepository(Contract)
        .count({ where: { customerId: customerToUpdate.id, isDraft: false } });
      skipValidation = finalContracts === 0;
    }

    if (!skipValidation) {
      // Validar datos del cliente (formato solamente, no campos obligatorios)
      validateCustomerData(customerFields, false);
    }

    Object.assign(customerToUpdate, customerFields);
    return await customerRepository.save(customerToUpdate);
  };

  export const remove = async (uuid: string): Promise<boolean> => {
    const customerRepository = dataSource.getRepository(Customer);
    const deleteResult = await customerRepository.delete({ uuid });

    if (deleteResult.affected === 0) {
      throw new NotFoundError("Cliente", uuid);
    }

    return true;
  };

  export const getDuplicated = async (
    conditions: Partial<Customer> & { cups?: string }
  ): Promise<Customer[]> => {
    if (!conditions.phoneNumber && !conditions.email && !conditions.iban && !conditions.cups) {
      return [];
    }

    const customerRepository = dataSource.getRepository(Customer);
    const query = customerRepository.createQueryBuilder("customer");

    if (conditions.cups) {
      query.leftJoin("customer.contracts", "contract");
    }

    const whereClauses: string[] = [];
    const parameters: object = {};

    if (conditions.phoneNumber) {
      whereClauses.push("customer.phoneNumber = :phoneNumber");
      parameters["phoneNumber"] = conditions.phoneNumber;
    }
    if (conditions.email) {
      whereClauses.push("customer.email = :email");
      parameters["email"] = conditions.email;
    }
    if (conditions.iban) {
      whereClauses.push("customer.iban = :iban");
      parameters["iban"] = conditions.iban;
    }
    if (conditions.cups) {
      whereClauses.push("contract.cups = :cups");
      parameters["cups"] = conditions.cups;
    }

    query.where(`(${whereClauses.join(" OR ")})`, parameters);

    const customers = await query.getMany();

    const uniqueCustomers = customers.filter(
      (customer, index, self) =>
        index ===
        self.findIndex(
          (c) => c.nationalId && customer.nationalId && c.nationalId === customer.nationalId
        )
    );

    return uniqueCustomers;
  };
}
