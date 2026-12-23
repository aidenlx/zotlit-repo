select textID from pdfText where version = :version and rules >= 0 and rules < :rules limit 1
